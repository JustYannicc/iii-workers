import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import type { handoverRoutes } from "managed-contract/routes";

import { accessLimits } from "./access-limits.ts";
import type { peerPolicy } from "./access-limits.ts";
import { open, pollBackoff, refuse, send } from "./exchange.ts";
import type { Target } from "./exchange.ts";
import type { Connection } from "./transport.ts";

type Route = (typeof handoverRoutes)[number];
const deniedHeaders = new Set([
  "transfer-encoding",
  "upgrade",
  "cookie",
  "origin",
  "sec-fetch-site",
  "x-api-key",
]);
const allowedReply = new Set([
  "content-type",
  "content-length",
  "cache-control",
  "retry-after",
]);
const bearer = /^Bearer [A-Za-z0-9_-]{43}$/u;
const digits = /^\d+$/u;

const framing = (req: IncomingMessage, route: Route) => {
  const fields = new Map<string, string>();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]?.toLowerCase() ?? "";
    if (deniedHeaders.has(name)) {
      return 400;
    }
    if (
      name === "content-type" ||
      name === "content-length" ||
      name === "authorization"
    ) {
      if (fields.has(name)) {
        return 400;
      }
      fields.set(name, req.rawHeaders[i + 1] ?? "");
    }
  }
  const size = fields.get("content-length") ?? "";
  if (digits.test(size) && Number(size) > route.maxBodyBytes) {
    return 413;
  }
  if (!digits.test(size) || size.startsWith("0")) {
    return 400;
  }
  const authorization = fields.get("authorization");
  if (
    fields.get("content-type") !== "application/json" ||
    (route.bearer === "none"
      ? authorization !== undefined
      : !bearer.test(authorization ?? ""))
  ) {
    return 400;
  }
  return {
    size: Number(size),
    headers: [
      "Content-Type",
      "application/json",
      "Content-Length",
      size,
      ...(authorization === undefined ? [] : ["Authorization", authorization]),
      "Connection",
      "close",
    ],
  };
};

const read = async (
  req: IncomingMessage,
  limit: number,
  signal: AbortSignal
) => {
  signal.throwIfAborted();
  // The peer may have closed between the headers and this read.
  if (req.destroyed) {
    throw new Error("Closed managed message");
  }
  const result = Promise.withResolvers<Buffer>();
  const chunks: Buffer[] = [];
  let size = 0;
  const failed = () => {
    result.reject(new Error("Incomplete managed message"));
  };
  const data = (chunk: Buffer) => {
    size += chunk.length;
    if (size > limit) {
      failed();
      return;
    }
    chunks.push(chunk);
  };
  const end = () => {
    result.resolve(Buffer.concat(chunks, size));
  };
  signal.addEventListener("abort", failed, { once: true });
  req
    .on("data", data)
    .once("error", failed)
    .once("end", end)
    .once("close", failed);
  try {
    return await result.promise;
  } finally {
    signal.removeEventListener("abort", failed);
    req
      .off("data", data)
      .off("error", failed)
      .off("end", end)
      .off("close", failed);
  }
};

const reply = async (
  answer: IncomingMessage,
  res: ServerResponse,
  route: Route,
  signal: AbortSignal
) => {
  const size = answer.headers["content-length"];
  // EOF alone cannot distinguish a complete refusal from a cut reply.
  if (
    size === undefined &&
    answer.statusCode !== 204 &&
    answer.headers["transfer-encoding"]?.toLowerCase() !== "chunked"
  ) {
    throw new Error("Unframed managed reply");
  }
  if (Number(size) > route.maxReplyBytes) {
    throw new Error("Oversized managed reply");
  }
  const bytes = await read(answer, route.maxReplyBytes, signal);
  if (
    !answer.complete ||
    (size !== undefined && bytes.length !== Number(size))
  ) {
    throw new Error("Incomplete managed reply");
  }
  const headers: string[] = [];
  for (let i = 0; i < answer.rawHeaders.length; i += 2) {
    const name = answer.rawHeaders[i]?.toLowerCase() ?? "";
    if (allowedReply.has(name)) {
      headers.push(name, answer.rawHeaders[i + 1] ?? "");
    }
  }
  res.sendDate = false;
  res.writeHead(answer.statusCode ?? 502, headers);
  res.end(bytes);
};

const exchange = async (
  stream: Duplex,
  req: IncomingMessage,
  headers: string[],
  body: Buffer,
  signal: AbortSignal
) => {
  const response = Promise.withResolvers<IncomingMessage>();
  const outgoing = send(stream, req, headers);
  outgoing.once("error", response.reject);
  outgoing.once("response", response.resolve);
  outgoing.once("upgrade", (_reply, socket) => {
    socket.destroy();
    response.reject(new Error("Unexpected managed upgrade"));
  });
  const abort = () => {
    outgoing.destroy(new Error("Managed request expired"));
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    outgoing.end(body);
    return await response.promise;
  } finally {
    signal.removeEventListener("abort", abort);
  }
};

const readFailure = (target: Target) =>
  target.cutoff?.aborted === true ? 503 : 400;

export const accessHandler = (identify: ReturnType<typeof peerPolicy>) => {
  const limits = accessLimits();
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    route: Route,
    target: Target
  ) => {
    const frame = framing(req, route);
    if (frame === 400 || frame === 413) {
      refuse(res, frame);
      return;
    }
    const peer = identify(
      req.socket.remoteAddress ?? "",
      req.headersDistinct["x-forwarded-for"]?.at(-1)
    );
    if (!limits.allow(peer, route.path)) {
      if (route.path === "/access/v1/device/poll") {
        refuse(res, 400, pollBackoff);
      } else {
        refuse(res, 429);
      }
      return;
    }
    const stop = new AbortController();
    res.once("close", () => {
      stop.abort();
    });
    const signal = AbortSignal.any([
      stop.signal,
      ...(target.cutoff ? [target.cutoff] : []),
      AbortSignal.timeout(route.deadlineMs),
    ]);
    const body = await read(
      req,
      frame.size,
      AbortSignal.any([signal, AbortSignal.timeout(5000)])
    ).catch(() => null);
    if (!body || body.length !== frame.size || !req.complete) {
      refuse(res, readFailure(target));
      return;
    }
    const release = limits.acquire(peer);
    if (!release) {
      refuse(res, 503);
      return;
    }
    let stream: Connection | undefined;
    try {
      stream = await open(target, signal);
      signal.throwIfAborted();
      const answer = await exchange(stream, req, frame.headers, body, signal);
      if (
        route.bearer !== "none" &&
        (answer.statusCode === 401 || answer.statusCode === 403)
      ) {
        limits.denied(peer);
      }
      await reply(answer, res, route, signal);
    } catch {
      refuse(res, stream && stream.bytesWritten > 0 ? 502 : 503);
    } finally {
      stream?.destroy();
      release();
    }
  };
};
