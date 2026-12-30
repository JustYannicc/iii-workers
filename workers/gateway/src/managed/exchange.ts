import { request } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { tooMany } from "../queue-share.ts";
import type { Connect, Connection } from "./transport.ts";

export interface Limits {
  readonly connectMs: number;
  readonly idleMs: number;
  readonly totalMs: number;
}

export interface Target extends Limits {
  readonly cutoff?: AbortSignal;
  readonly ready: () => Promise<boolean>;
  readonly connect: Connect;
}

// Only for a model request of which nothing reached the worker, so that
// trying again cannot pay for a turn twice.
export const unavailable = '{"error":{"code":"managed_unavailable"}}';
// The wait the worker gives for unavailable inventory, and the interval at
// which the Gateway reads the readiness of a pool that is ready.
export const retrySeconds = 5;
export const unconfirmed = "Gateway could not confirm the outcome.";

/** The same answer the writer gives, before anything is sent to it. */
export const refusedShare = JSON.stringify({
  error: { code: tooMany.code, message: tooMany.code },
});
export const pollBackoff = '{"source":"gateway","error":"slow_down"}';

// Only the writer may return a single-field JSON refusal. A lost reply
// cannot tell the caller whether the writer already applied the change.
export const refuse = (
  res: ServerResponse,
  status: number,
  json?: string,
  waitSeconds?: number
) => {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  if (status === 502) {
    res.setHeader("x-should-retry", "false");
  }
  if (json === unavailable) {
    res.setHeader("retry-after", retrySeconds);
  }
  if (waitSeconds !== undefined) {
    res.setHeader("retry-after", waitSeconds);
  }
  const body =
    json ?? (status >= 500 ? unconfirmed : "Gateway refused the request.");
  res.writeHead(status, {
    connection: "close",
    "content-length": Buffer.byteLength(body),
    "content-type": json === undefined ? "text/plain" : "application/json",
    "cache-control": "no-store",
  });
  res.end(body);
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
