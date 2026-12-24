import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import { connect } from "node:net";

import { Schema } from "effect";

import { NoticeError } from "./access.ts";
import type { OpenBrowser } from "./admin.ts";
import { portHolder } from "./port-holder.ts";

interface Flow {
  readonly url: string;
  readonly state: string;
  readonly port: number;
  readonly expiresAt: number;
}

const invalid = () =>
  new NoticeError("Invalid administrator sign-in callback.");
const expired = () =>
  new NoticeError(
    "Administrator sign-in timed out. Close its browser tab, then start again."
  );

export const callbackCode = (
  remote: string | undefined,
  target: string,
  state: string
) => {
  if (remote !== "127.0.0.1") {
    throw new NoticeError(
      "Administrator sign-in requires a loopback callback."
    );
  }
  if (
    !target.startsWith("/callback?") ||
    target.length > 8192 ||
    target.includes("#")
  ) {
    throw invalid();
  }
  const params = new URLSearchParams(target.slice("/callback?".length));
  if (params.getAll("state").length !== 1 || params.get("state") !== state) {
    return;
  }
  if (params.has("error") || (params.get("code") ?? "") === "") {
    throw new NoticeError("Administrator sign-in was not completed.");
  }
  const code = params.get("code") ?? "";
  if (
    new Set(params.keys()).size !== params.size ||
    !/^[\u0021-\u007E]{1,2048}$/u.test(code)
  ) {
    throw invalid();
  }
  return code;
};

const loopback = /^http:\/\/127\.0\.0\.1:(?<port>[1-9]\d{3,4})\/callback$/u;
export const callbackPort = (redirectUri: string) => {
  const port = Number(loopback.exec(redirectUri)?.groups?.port);
  return port >= 1024 && port <= 65_535 ? port : undefined;
};

const occupied = (port: number) => {
  const holder =
    portHolder(port) ?? "another program, possibly one of another user";
  return new NoticeError(
    `Port ${port} on 127.0.0.1 is already in use by ${holder}. This pool requires that port for administrator sign-in. Wait for any other pools administrator command to finish or close that program, then start again. No sign-in was opened.`
  );
};

const unusable = (port: number) =>
  new NoticeError(
    `Cannot listen on port ${port} of 127.0.0.1, which this pool requires for administrator sign-in. No sign-in was opened.`
  );
const codeOf = (error: Error) => ("code" in error ? error.code : undefined);

// macOS lets a listener on 127.0.0.1 start beside one on all addresses, which
// would take over the port when this command ends. Only a refused connection
// shows that nothing listens there.
export const requireUnused = async (port: number, host = "127.0.0.1") => {
  const socket = connect({ host, port });
  try {
    await once(socket, "connect", { signal: AbortSignal.timeout(2000) });
  } catch (error) {
    if (error instanceof Error && codeOf(error) === "ECONNREFUSED") {
      return;
    }
    throw unusable(port);
  } finally {
    socket.destroy();
  }
  throw occupied(port);
};

const listen = async (port: number) => {
  const server = createServer();
  server.maxRequestsPerSocket = 1;
  server.listen({ host: "127.0.0.1", port, exclusive: true });
  await once(server, "listening");
  return server;
};
const listenFixed = async (port: number) => {
  await requireUnused(port);
  try {
    return await listen(port);
  } catch (error) {
    throw error instanceof Error && codeOf(error) === "EADDRINUSE"
      ? occupied(port)
      : unusable(port);
  }
};
const release = (server: Server) => {
  server.close();
  server.closeAllConnections();
};
const portOf = (server: Server) => {
  const address = server.address();
  if (
    address === null ||
    Schema.is(Schema.String)(address) ||
    address.address !== "127.0.0.1" ||
    address.port < 1024
  ) {
    throw new NoticeError(
      "Cannot reserve a loopback port for administrator sign-in."
    );
  }
  return address.port;
};

const validRequest = (req: IncomingMessage, host: string) =>
  req.method === "GET" &&
  req.headersDistinct.host?.length === 1 &&
  req.headers.host === host &&
  req.headers["transfer-encoding"] === undefined &&
  (req.headers["content-length"] ?? "0") === "0";

export const loopbackCode = async (
  open: OpenBrowser,
  now: () => number,
  start: (redirectUri: string) => Promise<Flow>
) => {
  // Port 0 takes a free port from the OS.
  let server = await listen(0);
  try {
    const offered = portOf(server);
    const flow = await start(`http://127.0.0.1:${offered}/callback`);
    if (flow.port !== offered) {
      // The pool fixed the callback port. Hold it before the browser learns the
      // sign-in address, or stop: another port would never match at the issuer.
      release(server);
      server = await listenFixed(flow.port);
    }
    const host = `127.0.0.1:${flow.port}`;
    const origin = `http://${host}`;
    const time = flow.expiresAt - now();
    if (time <= 0) {
      throw expired();
    }
    // The OS may pass a browser launch target via argv. Keep OAuth fields out of it.
    const launch = `/open/${randomBytes(24).toString("base64url")}`;
    let opened = false;
    let consumed = false;
    const result = Promise.withResolvers<string>();
    server.on("request", (req, res) => {
      const headers = {
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'",
        connection: "close",
        "content-type": "text/plain",
      };
      if (consumed || !validRequest(req, host)) {
        res.writeHead(400, headers).end("Invalid request.");
        return;
      }
      if (
        !opened &&
        req.url === launch &&
        req.socket.remoteAddress === "127.0.0.1"
      ) {
        opened = true;
        res.writeHead(302, { ...headers, location: flow.url }).end();
        return;
      }
      if (
        !opened ||
        req.url === undefined ||
        !req.url.startsWith("/callback?")
      ) {
        res.writeHead(404, headers).end("Not found.");
        return;
      }
      try {
        const code = callbackCode(
          req.socket.remoteAddress,
          req.url,
          flow.state
        );
        if (code === undefined) {
          res
            .writeHead(400, headers)
            .end("Administrator sign-in state mismatch.");
          return;
        }
        consumed = true;
        res
          .writeHead(200, headers)
          .end("Response received. Return to the terminal.", () => {
            result.resolve(code);
          });
      } catch (error) {
        consumed = true;
        res.writeHead(400, headers).end("Invalid sign-in response.", () => {
          result.reject(error);
        });
      }
    });
    const timeout = AbortSignal.timeout(time);
    const launchBrowser = async () => {
      try {
        await open(origin + launch);
      } catch {
        throw new NoticeError(
          "Cannot launch the browser for administrator sign-in."
        );
      }
    };
    const [, code] = await Promise.race([
      Promise.all([launchBrowser(), result.promise]),
      once(timeout, "abort").then((): never => {
        throw expired();
      }),
    ]);
    if (now() >= flow.expiresAt) {
      throw expired();
    }
    return { code, state: flow.state };
  } finally {
    release(server);
  }
};
