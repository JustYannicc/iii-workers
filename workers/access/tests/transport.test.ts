import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { Socket } from "node:net";
import { inspect } from "node:util";

import { Schema } from "effect";
import { expect, it } from "vitest";

import {
  AccessExchangeError,
  AccessVerificationError,
  boundAccessClient,
  isAccessOutcomeUnknown,
} from "../src/client.ts";
import type { Principal } from "../src/client.ts";
import { secret } from "../src/keys.ts";
import { respondReady } from "../src/testing.ts";

const token = { pool: "test", owner: secret(), generation: 3 };
const session = secret();
const body = Buffer.from(JSON.stringify({ deviceCode: secret() }));
const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || Schema.is(Schema.String)(address)) {
    throw new Error("Missing listener");
  }
  return address.port;
};
const stop = (server: Server) => {
  server.close();
  server.closeAllConnections();
};

const routes = [
  { path: "/internal/verify", method: "verify" },
  { path: "/internal/session", method: "verifySession" },
  { path: "/internal/tools", method: "verifyTools" },
  { path: "/internal/tools/consume", method: "consumeTools" },
  { path: "/access/v1/device/start", key: undefined, payload: "{}" },
  { path: "/access/v1/device/poll", key: undefined, payload: body.toString() },
  { path: "/access/v1/keys/issue", key: session, payload: '{"kind":"short"}' },
  { path: "/access/v1/keys/rotate", key: session, payload: '{"kind":"short"}' },
  { path: "/access/v1/logout", key: session, payload: "{}" },
] as const;
const principal = {
  caller: "one",
  credential: "first",
  team: "team",
  admin: false,
  expiresAt: Date.now() + 60_000,
  maxConcurrent: 1,
  entitlements: [],
};

const unavailable = { name: "AccessExchangeError", reason: "unavailable" };
const uncertain = { name: "AccessExchangeError", reason: "outcome_unknown" };
const blocked = { name: "AccessVerificationError", reason: "unavailable" };
const modes = [
  {
    mode: "success",
    verify: [principal],
    exchange: [principal],
    received: [true],
  },
  { mode: "close", verify: [blocked], exchange: [unavailable], received: [] },
  // A FIN can arrive just after the local write, before the peer reads it.
  {
    mode: "fin",
    verify: [blocked],
    exchange: [unavailable, uncertain],
    received: [],
  },
  { mode: "lost", verify: [blocked], exchange: [uncertain], received: [true] },
] as const;

const outcome = async (call: Promise<Response | Principal>) => {
  try {
    const result = await call;
    if (result instanceof Response) {
      if (result.headers.has("set-cookie") || result.status !== 200) {
        throw new Error("Invalid exchange response");
      }
      const value: unknown = await result.json();
      return value;
    }
    return result;
  } catch (error) {
    if (
      error instanceof AccessExchangeError ||
      error instanceof AccessVerificationError
    ) {
      return { name: error.name, reason: error.reason };
    }
    throw error;
  }
};

it.each(
  routes.flatMap((route) =>
    modes.map(({ mode, verify, exchange, received }) => ({
      route,
      mode,
      path: route.path,
      received,
      expected: "method" in route ? verify : exchange,
    }))
  )
)(
  "binds $path to the original connection on $mode",
  async ({ route, mode, received, expected }) => {
    let connections = 0;
    let verified: Socket | undefined;
    const probes: boolean[] = [];
    const posts: boolean[] = [];
    const replacement = createServer((_, res) => {
      res.destroy();
    });
    replacement.on("connection", () => {
      connections += 1;
    });
    const losesProofSocket = mode === "close" || mode === "fin";
    const original = createServer((req, res) => {
      const { socket } = req;
      if (req.url === "/internal/ready") {
        probes.push(
          req.headers.authorization === undefined &&
            req.headers.cookie === undefined &&
            req.headers["cache-control"] === "no-store" &&
            req.method === "GET" &&
            req.headers["transfer-encoding"] === undefined &&
            Number(req.headers["content-length"] ?? 0) === 0
        );
        res.once("finish", () => {
          verified = socket;
          if (mode === "fin") {
            socket.end();
          }
        });
        if (losesProofSocket) {
          // Keep the accepted socket until a different server owns the port.
          original.close();
          replacement.listen(port, "127.0.0.1", () => {
            res.setHeader(
              "connection",
              mode === "close" ? "close" : "keep-alive"
            );
            respondReady(req, res, token);
          });
        } else {
          respondReady(req, res, token);
        }
        return;
      }
      const key = "method" in route ? session : route.key;
      const bytes: Buffer[] = [];
      req.on("data", (chunk: Buffer) => {
        bytes.push(chunk);
      });
      req.once("end", () => {
        posts.push(
          verified === socket &&
            req.method === "POST" &&
            req.url === route.path &&
            req.headers.authorization ===
              (key === undefined ? undefined : `Bearer ${key}`) &&
            Buffer.concat(bytes).toString() ===
              ("method" in route ? "" : route.payload)
        );
        if (mode === "lost") {
          original.close();
          replacement.listen(port, "127.0.0.1", () => {
            socket.destroy();
          });
          return;
        }
        res.writeHead(200, {
          "content-type": "application/json",
          "set-cookie": session,
        });
        res.end(JSON.stringify(principal));
      });
    });
    const port = await listen(original);
    try {
      const client = boundAccessClient(port, token);
      const signal = AbortSignal.timeout(3000);
      const call =
        "method" in route
          ? client[route.method](session, signal)
          : client.exchange(
              route.path,
              Buffer.from(route.payload),
              route.key,
              signal
            );
      expect(expected).toContainEqual(await outcome(call));
      expect(probes).toEqual([true]);
      expect(posts).toEqual(received);
      expect(replacement.listening).toBe(mode !== "success");
      expect(connections).toBe(0);
    } finally {
      stop(original);
      stop(replacement);
    }
  }
);

it("rejects stale generation, invalid paths, oversized requests, misplaced or missing bearers and cancellation before writing", async () => {
  const { signal } = new AbortController();
  let probes = 0;
  let posts = 0;
  const server = createServer((req, res) => {
    if (req.method === "GET") {
      probes += 1;
      respondReady(req, res, token);
      return;
    }
    posts += 1;
    res.destroy();
  });
  const port = await listen(server);
  try {
    const { exchange } = boundAccessClient(port, token);
    const stale = boundAccessClient(port, { ...token, generation: 2 });
    await Promise.all(
      [
        // @ts-expect-error An untyped caller must still be confined to the relay routes.
        exchange("/internal/keys", body, session, signal),
        // @ts-expect-error A path with a query is not a relay route.
        exchange("/access/v1/logout?other", body, session, signal),
        exchange("/access/v1/logout", body, undefined, signal),
        exchange("/access/v1/logout", body, `${session}\r\n`, signal),
        exchange("/access/v1/device/start", body, session, signal),
        exchange(
          "/access/v1/device/poll",
          Buffer.alloc(4097),
          undefined,
          signal
        ),
        exchange(
          "/access/v1/logout",
          body,
          session,
          AbortSignal.abort(new AccessExchangeError("outcome_unknown"))
        ),
        stale.exchange("/access/v1/logout", body, session, signal),
      ].map(async (call) => {
        await expect(call).rejects.toMatchObject({ reason: "unavailable" });
      })
    );
    expect(probes).toBe(1);
    expect(posts).toBe(0);
  } finally {
    stop(server);
  }
});

it.each(["closed", "oversized", "redirect", "abort"])(
  "never retries or exposes details after a possible write with a %s response",
  async (mode) => {
    const controller = new AbortController();
    let posts = 0;
    const server = createServer((req, res) => {
      if (req.method === "GET") {
        respondReady(req, res, token);
        return;
      }
      posts += 1;
      req.resume();
      res.writeHead(mode === "redirect" ? 307 : 200, {
        "content-type": "application/json",
        location: "/other",
      });
      res.write(session);
      if (mode === "abort") {
        controller.abort(new Error(session));
      } else if (mode === "closed") {
        res.destroy();
      } else {
        res.end(" ".repeat(16_384));
      }
    });
    const port = await listen(server);
    try {
      const client = boundAccessClient(port, token);
      const [result] = await Promise.allSettled([
        client.exchange(
          "/access/v1/keys/rotate",
          body,
          session,
          controller.signal
        ),
      ]);
      if (result.status !== "rejected") {
        throw new Error("Unexpected success");
      }
      const failure: unknown = result.reason;
      expect(isAccessOutcomeUnknown(failure)).toBe(true);
      expect(inspect(failure)).not.toContain(session);
      expect(posts).toBe(1);
    } finally {
      stop(server);
    }
  }
);
