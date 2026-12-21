import { request } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import type { Connect, Connection } from "./transport.ts";

export interface Limits {
  readonly connectMs: number;
  readonly idleMs: number;
  readonly totalMs: number;
}

export interface Target extends Limits {
  readonly ready: () => Promise<boolean>;
  readonly connect: Connect;
}

export const unavailable = '{"error":{"code":"managed_unavailable"}}';

export const refuse = (res: ServerResponse, status: number, code?: string) => {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  if (status === 503) {
    res.setHeader("retry-after", "5");
  }
  res.writeHead(status, {
    connection: "close",
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(status === 503 ? unavailable : JSON.stringify({ error: code }));
};

// A late result still belongs to the abandoned call. Close it without
// writing anything, including when readiness changed during verification.
export const open = async (target: Target, signal: AbortSignal) => {
  const timeout = AbortSignal.any([
    signal,
    AbortSignal.timeout(target.connectMs),
  ]);
  const pending = Promise.withResolvers<Connection>();
  const cancel = () => {
    pending.reject(new Error("Managed connection unavailable"));
  };
  timeout.throwIfAborted();
  timeout.addEventListener("abort", cancel, { once: true });
  const verify = async () => {
    if (!(await target.ready()) || timeout.aborted) {
      cancel();
      return;
    }
    const stream = await target.connect();
    stream.on("error", () => {
      stream.destroy();
    });
    let accepted = false;
    try {
      if (
        !timeout.aborted &&
        (await target.ready()) &&
        !timeout.aborted &&
        !stream.destroyed &&
        stream.readable &&
        stream.writable
      ) {
        accepted = true;
        pending.resolve(stream);
      } else {
        cancel();
      }
    } finally {
      if (!accepted) {
        stream.destroy();
      }
    }
  };
  verify().catch(cancel);
  try {
    return await pending.promise;
  } finally {
    timeout.removeEventListener("abort", cancel);
  }
};

// Supplying createConnection without an Agent uses the verified stream
// directly. No address lookup or second connection is permitted.
export const send = (
  stream: Duplex,
  req: IncomingMessage,
  headers: string[]
) => {
  const outgoing = request({
    createConnection: () => stream,
    method: req.method,
    path: req.url,
    setHost: false,
    headers,
  });
  outgoing.once("socket", () => {
    stream.resume();
  });
  return outgoing;
};
