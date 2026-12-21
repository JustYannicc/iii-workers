// Framing of the managed identity and administration rows, applied by the
// worker on its own (contract v3.3, "Framing, at the Gateway and again at the
// worker"). It never relies on the ordinary Gateway having checked anything.
import type { IncomingMessage, ServerResponse } from "node:http";
import { finished } from "node:stream/promises";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { handoverRoute } from "managed-contract/routes";

// One row of the handover table, as the worker reads it.
export interface Row {
  readonly path: string;
  readonly maxBodyBytes: number;
  readonly maxReplyBytes: number;
  readonly deadlineMs: number;
  readonly bearer: "none" | "session" | "admin" | "tools";
}

// Each answer the worker gives has a fixed body. Nothing from Access, Proxy
// or an exception is ever written to the caller.
export type Code =
  | "invalid_request"
  | "request_too_large"
  | "access_denied"
  | "rate_limited"
  | "too_many_keys"
  | "authorization_pending"
  | "slow_down"
  | "expired_token"
  | "key_missing"
  | "conflict"
  | "model_unavailable"
  | "blocked"
  | "outcome_unknown"
  | "managed_unavailable";

export interface Answer {
  readonly status: number;
  readonly code?: Code;
  readonly retryAfter?: number;
}

const refused = new Set([
  "transfer-encoding",
  "upgrade",
  "cookie",
  "origin",
  "sec-fetch-site",
  "x-api-key",
]);
const bearer = /^Bearer (?<key>[A-Za-z0-9_-]{43})$/u;

// Counts every header as sent, before Node combines or drops duplicates.
const valuesOf = (req: IncomingMessage) => {
  const values = new Map<string, string[]>();
  for (let index = 0; index + 1 < req.rawHeaders.length; index += 2) {
    const name = (req.rawHeaders[index] ?? "").toLowerCase();
    const list = values.get(name) ?? [];
    list.push(req.rawHeaders[index + 1] ?? "");
    values.set(name, list);
  }
  return values;
};

export type Framed =
  | { readonly ok: true; readonly session: string | undefined }
  | { readonly ok: false; readonly answer: Answer };

// A table row only: the caller matched the exact request target and method.
const oversized = (lengths: readonly string[], limit: number) =>
  lengths.length === 1 &&
  /^\d+$/u.test(lengths[0] ?? "") &&
  Number(lengths[0]) > limit;

// One positive Content-Length, one exact JSON type, none of the refused
// headers, and exactly as many Authorization headers as the row takes.
const wellFormed = (values: Map<string, string[]>, wantsBearer: boolean) => {
  const lengths = values.get("content-length") ?? [];
  const types = values.get("content-type") ?? [];
  const auth = values.get("authorization") ?? [];
  return (
    lengths.length === 1 &&
    /^[1-9]\d*$/u.test(lengths[0] ?? "") &&
    types.length === 1 &&
    types[0] === "application/json" &&
    ![...values.keys()].some((name) => refused.has(name)) &&
    auth.length === (wantsBearer ? 1 : 0)
  );
};

export const frame = (req: IncomingMessage, row: Row): Framed => {
  const values = valuesOf(req);
  if (oversized(values.get("content-length") ?? [], row.maxBodyBytes)) {
    return { ok: false, answer: { status: 413, code: "request_too_large" } };
  }
  const wantsBearer = row.bearer !== "none";
  const auth = values.get("authorization") ?? [];
  if (!wellFormed(values, wantsBearer)) {
    return { ok: false, answer: { status: 400, code: "invalid_request" } };
  }
  if (!wantsBearer) {
    return { ok: true, session: undefined };
  }
  const key = bearer.exec(auth[0] ?? "")?.groups?.key;
  return key === undefined
    ? { ok: false, answer: { status: 400, code: "invalid_request" } }
    : { ok: true, session: key };
};

export type JsonObject = Schema.JsonObject;
const decodeObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.JsonObject)
);

// Keep a byte-order mark in the text so the JSON parser refuses it.
export const utf8 = (body: Buffer) => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      body
    );
  } catch {
    return null;
  }
};

export const parseObject = (body: Buffer): JsonObject | undefined =>
  Option.getOrUndefined(decodeObject(utf8(body)));

export type Body =
  | { readonly ok: true; readonly bytes: Buffer; readonly value: JsonObject }
  | { readonly ok: false };

// Called after framing has checked the declared size.
export const readBytes = async (
  req: IncomingMessage,
  limit: number,
  signal: AbortSignal
): Promise<Buffer | undefined> => {
  const chunks: Buffer[] = [];
  let size = 0;
  let over = false;
  const onData = (chunk: Buffer) => {
    size += chunk.byteLength;
    if (size > limit) {
      over = true;
      chunks.length = 0;
    } else if (!over) {
      chunks.push(chunk);
    }
  };
  req.on("data", onData);
  try {
    await finished(req, { cleanup: true, signal });
  } catch {
    return;
  } finally {
    req.off("data", onData);
  }
  if (
    over ||
    size === 0 ||
    !req.complete ||
    size !== Number(req.headers["content-length"])
  ) {
    return;
  }
  return Buffer.concat(chunks, size);
};

export const readBody = async (
  req: IncomingMessage,
  limit: number,
  signal: AbortSignal
): Promise<Body> => {
  const bytes = await readBytes(req, limit, signal);
  if (!bytes) {
    return { ok: false };
  }
  const value = parseObject(bytes);
  return value === undefined ? { ok: false } : { ok: true, bytes, value };
};

const write = (
  res: ServerResponse,
  status: number,
  body: Uint8Array | undefined,
  retryAfter?: number
) => {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  if (retryAfter !== undefined) {
    res.setHeader("retry-after", retryAfter);
  }
  if (body !== undefined) {
    res.setHeader("content-type", "application/json");
  }
  res.shouldKeepAlive = false;
  res.writeHead(status, {
    "cache-control": "no-store",
    connection: "close",
    "content-length": body?.byteLength ?? 0,
  });
  res.end(body);
};

// A fixed answer, or the empty 404 every path outside the served rows gets.
export const send = (res: ServerResponse, answer: Answer) => {
  write(
    res,
    answer.status,
    answer.code === undefined
      ? undefined
      : Buffer.from(JSON.stringify({ error: answer.code })),
    answer.retryAfter
  );
};

// A success body the caller checked: a JSON object within the row's cap.
export const sendData = (res: ServerResponse, status: number, body: Buffer) => {
  write(res, status, body);
};

export const notFound: Answer = { status: 404 };
export const unavailable: Answer = {
  status: 503,
  code: "managed_unavailable",
  retryAfter: 1,
};
export const unknown: Answer = { status: 502, code: "outcome_unknown" };

export const routeOf = (req: IncomingMessage) =>
  req.method === "POST" ? handoverRoute(req.url) : undefined;
