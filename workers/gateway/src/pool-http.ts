// A separate HTTP boundary for Models. Neither a session nor a provider
// callback belongs on the engine connection, even with trace payloads off.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Schema } from "effect";

export interface Reply {
  status: number;
  body: Schema.Json;
  cookie?: string;
}
export const ok = (body: Schema.Json): Reply => ({ status: 200, body });
export const failure = (status: number): Reply => ({
  status,
  body: { error: status },
});
export const sessionName = "__Host-models";
export const cookie = (id: string, seconds: number) =>
  `${sessionName}=${id}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${seconds}`;

const readBody = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const bytes of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(bytes)) {
      return;
    }
    size += bytes.length;
    if (size > 4096) {
      return;
    }
    chunks.push(bytes);
  }
  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
    );
    return parsed;
  } catch {
    return null;
  }
};

export interface PrivateRequest {
  path: string;
  body: unknown;
  signal: AbortSignal;
  handle: string;
}

type Handler = (request: PrivateRequest) => Promise<Reply>;

const browserHandle = (req: IncomingMessage) => {
  const matches =
    req.headers.cookie
      ?.split(";")
      .map((part) => part.trim())
      .filter((part) => part.startsWith(`${sessionName}=`)) ?? [];
  if (matches.length > 1) {
    return;
  }
  return matches[0]?.slice(sessionName.length + 1) ?? "";
};

const channel = (
  req: IncomingMessage,
  origin: string,
  browser: Handler,
  cli: Handler
) => {
  if (
    req.method !== "POST" ||
    req.headersDistinct["content-type"]?.length !== 1 ||
    req.headers["content-type"] !== "application/json"
  ) {
    return;
  }
  if (
    req.url === "/pool/v1/sign-in/start" ||
    req.url === "/pool/v1/sign-in/complete"
  ) {
    if (
      req.headers.origin !== undefined ||
      req.headers.cookie !== undefined ||
      req.headersDistinct.authorization?.length !== 1
    ) {
      return;
    }
    const handle = /^Bearer (?<session>[\u0021-\u007E]+)$/u.exec(
      req.headers.authorization ?? ""
    )?.groups?.session;
    return handle === undefined ? undefined : { handle, handler: cli };
  }
  if (
    req.headers.origin !== origin ||
    req.headers.authorization !== undefined
  ) {
    return;
  }
  const handle = browserHandle(req);
  return handle === undefined ? undefined : { handle, handler: browser };
};

export const privateHttp = (origin: string, browser: Handler, cli: Handler) => {
  const url = URL.parse(origin);
  if (url?.protocol !== "https:" || url.origin !== origin) {
    throw new Error("Models requires a trusted HTTPS origin.");
  }
  return async (req: IncomingMessage, res: ServerResponse) => {
    const controller = new AbortController();
    res.once("close", () => {
      controller.abort();
    });
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(20_000),
    ]);
    const respond = ({ status, body, cookie: updated }: Reply) => {
      const payload = JSON.stringify(body);
      if (updated !== undefined) {
        res.setHeader("Set-Cookie", updated);
      }
      res.writeHead(status, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(payload);
    };
    try {
      const source = channel(req, origin, browser, cli);
      if (!source) {
        respond(failure(403));
        return;
      }
      const body = await readBody(req);
      if (body === undefined || body === null || signal.aborted) {
        respond(failure(400));
        return;
      }
      respond(
        await source.handler({
          path: req.url ?? "",
          handle: source.handle,
          body,
          signal,
        })
      );
    } catch {
      if (!res.headersSent) {
        respond(failure(503));
      }
    }
  };
};
