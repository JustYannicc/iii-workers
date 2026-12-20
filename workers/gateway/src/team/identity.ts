import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { finished } from "node:stream/promises";

import { isAccessOutcomeUnknown } from "access/client";
import type { AccessExchange } from "access/client";
import * as Schema from "effect/Schema";

import { verificationFailure } from "./verification.ts";

const isAccessPath = Schema.is(
  Schema.Literals([
    "/access/v1/device/start",
    "/access/v1/device/poll",
    "/access/v1/keys/issue",
    "/access/v1/keys/rotate",
    "/access/v1/logout",
  ])
);
const TOOLS_PATH = "/access/v1/tools";
const MAX_ACCESS_REQUEST_BYTES = 4 * 1024;
const MAX_TOOLS_REQUEST_BYTES = 16 * 1024;
const MAX_RESPONSE_BYTES = 16 * 1024;
const UPSTREAM_TIMEOUT_MS = 5000;

const headersFor = (
  req: IncomingMessage,
  name: string
): string[] | undefined => {
  const normalized = name.toLowerCase();
  const values: string[] = [];
  for (let index = 0; index < req.rawHeaders.length; index += 2) {
    if (req.rawHeaders[index]?.toLowerCase() === normalized) {
      const value = req.rawHeaders[index + 1];
      if (value === undefined) {
        return;
      }
      values.push(value);
    }
  }
  if (values.length > 0) {
    return values.length === 1 ? values : undefined;
  }

  const parsed = req.headers[normalized];
  if (parsed === undefined) {
    return [];
  }
  if (Array.isArray(parsed)) {
    return;
  }
  return [parsed];
};

const validCredential = (value: string) =>
  value.length > 0 && /^[\u0021-\u007E]+$/u.test(value) && !value.includes(",");

/** Reads the single inference credential from supported client headers. */
export const inferenceKey = (req: IncomingMessage): string | undefined => {
  const authorization = headersFor(req, "authorization");
  const apiKeys = headersFor(req, "x-api-key");
  if (authorization === undefined || apiKeys === undefined) {
    return;
  }

  let bearer: string | undefined;
  if (authorization.length === 1) {
    const match = /^Bearer[ \t]+(?<credential>[^\s,]+)$/iu.exec(
      authorization[0] ?? ""
    );
    const candidate = match?.groups?.credential;
    if (candidate === undefined || !validCredential(candidate)) {
      return;
    }
    bearer = candidate;
  }

  let apiKey: string | undefined;
  if (apiKeys.length === 1) {
    const candidate = apiKeys[0]?.trim();
    if (candidate === undefined || !validCredential(candidate)) {
      return;
    }
    apiKey = candidate;
  }

  if (bearer !== undefined && apiKey !== undefined) {
    return bearer === apiKey ? bearer : undefined;
  }
  return bearer ?? apiKey;
};

const sendJson = (
  res: ServerResponse,
  status: number,
  value: Readonly<Record<string, string>>
) => {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "cache-control": "no-store",
    connection: "close",
    "content-length": Buffer.byteLength(body),
    "content-type": "application/json; charset=utf-8",
    pragma: "no-cache",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
};

interface JsonRequest {
  readonly body: Buffer;
  readonly value: typeof Schema.Json.Type;
}

type ToolPayload = typeof Schema.Json.Type;
type ToolAcceptor = (
  key: string,
  payload: ToolPayload,
  signal: AbortSignal,
  until?: number
) => Promise<boolean>;
interface InvalidRequest {
  readonly status: 400 | 413;
}

export const readJson = async (
  req: IncomingMessage,
  limit: number,
  signal?: AbortSignal
): Promise<JsonRequest | InvalidRequest> => {
  const lengths = headersFor(req, "content-length");
  if (lengths === undefined || lengths.length > 1) {
    return { status: 400 };
  }
  if (lengths.length === 1) {
    const length = lengths[0] ?? "";
    if (!/^\d+$/u.test(length)) {
      return { status: 400 };
    }
    if (Number(length) > limit) {
      return { status: 413 };
    }
  }

  const contentTypes = headersFor(req, "content-type");
  if (
    contentTypes === undefined ||
    contentTypes.length !== 1 ||
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/iu.test(
      contentTypes[0] ?? ""
    )
  ) {
    return { status: 400 };
  }

  const chunks: Uint8Array[] = [];
  let size = 0;
  let tooLarge = false;
  const onData = (chunk: Uint8Array) => {
    size += chunk.byteLength;
    if (size > limit) {
      tooLarge = true;
      chunks.length = 0;
      return;
    }
    if (!tooLarge) {
      chunks.push(chunk);
    }
  };
  req.on("data", onData);
  try {
    await finished(req, { cleanup: true, signal });
  } catch {
    return { status: 400 };
  } finally {
    req.off("data", onData);
  }
  if (tooLarge) {
    return { status: 413 };
  }
  if (size === 0) {
    return { status: 400 };
  }
  const body = Buffer.concat(chunks, size);
  try {
    const decoded: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(body)
    );
    const value = Schema.decodeUnknownSync(Schema.Json)(decoded);
    return { body, value };
  } catch {
    return { status: 400 };
  }
};

const responseBody = async (
  response: Response,
  limit: number
): Promise<Uint8Array | null> => {
  if (response.body === null) {
    return new Uint8Array();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const readNext = async (): Promise<Uint8Array | null> => {
    const part = await reader.read();
    if (part.done) {
      return Buffer.concat(chunks, size);
    }
    if (!(part.value instanceof Uint8Array)) {
      return null;
    }
    size += part.value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
    return await readNext();
  };
  try {
    return await readNext();
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
};

const endpointSession = (req: IncomingMessage, path: string) => {
  if (path === "/access/v1/device/start" || path === "/access/v1/device/poll") {
    const authorization = headersFor(req, "authorization");
    const apiKey = headersFor(req, "x-api-key");
    if (authorization?.length === 0 && apiKey?.length === 0) {
      return "";
    }
    return null;
  }

  const authorization = headersFor(req, "authorization");
  const apiKey = headersFor(req, "x-api-key");
  if (
    authorization === undefined ||
    authorization.length !== 1 ||
    apiKey === undefined ||
    apiKey.length !== 0
  ) {
    return null;
  }
  const match = /^Bearer[ \t]+(?<credential>[^\s,]+)$/iu.exec(
    authorization[0] ?? ""
  );
  const session = match?.groups?.credential;
  if (session !== undefined && validCredential(session)) {
    return session;
  }
  return null;
};

const clientClosed = (res: ServerResponse) =>
  res.destroyed || res.writableEnded;

// The listener and a delayed access callback must share the same deadline.
// Keep the stopped entry for late callbacks, only as long as the request lives.
const startUpload = (req: IncomingMessage, res: ServerResponse) => {
  const until = performance.now() + UPSTREAM_TIMEOUT_MS;
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => {
    clearTimeout(timer);
    req.off("aborted", stop);
    res.off("close", stop);
    res.off("finish", stop);
    controller.abort();
  };
  const expire = () => {
    stop();
    if (!clientClosed(res)) {
      sendJson(res, 503, { error: "unavailable" });
    }
  };
  const timer = setTimeout(expire, UPSTREAM_TIMEOUT_MS);
  req.once("aborted", stop);
  res.once("close", stop);
  res.once("finish", stop);
  const active = () => {
    if (
      signal.aborted ||
      clientClosed(res) ||
      (req.destroyed && !req.complete)
    ) {
      return false;
    }
    // A promise can settle after the deadline before its timer runs.
    if (performance.now() >= until) {
      expire();
      return false;
    }
    return true;
  };
  return { active, signal, stop, until };
};

type Upload = ReturnType<typeof startUpload>;
const uploads = new WeakMap<IncomingMessage, Upload>();

export const toolUpload = (req: IncomingMessage, res: ServerResponse) => {
  if (req.method !== "POST" || req.url !== TOOLS_PATH) {
    return;
  }
  const upload = uploads.get(req) ?? startUpload(req, res);
  uploads.set(req, upload);
  return upload;
};

const readRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  limit: number,
  upload?: Upload
) => {
  const body = await readJson(req, limit, upload?.signal);
  if (upload && !upload.active()) {
    return;
  }
  if ("status" in body) {
    sendJson(
      res,
      body.status,
      body.status === 413
        ? { error: "request_too_large" }
        : { error: "invalid_request" }
    );
    return;
  }
  return body;
};

const handleTools = async (
  req: IncomingMessage,
  res: ServerResponse,
  acceptTools: ToolAcceptor | undefined,
  upload: Upload
) => {
  const { signal, active, until } = upload;
  try {
    if (acceptTools === undefined) {
      sendJson(res, 503, { error: "tools_unavailable" });
      return;
    }
    const key = inferenceKey(req);
    if (key === undefined) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    const parsed = await readRequest(req, res, MAX_TOOLS_REQUEST_BYTES, upload);
    if (!parsed || !active()) {
      return;
    }
    const cancelled = once(signal, "abort").then(() => false);
    const accepted = await Promise.race([
      acceptTools(key, parsed.value, signal, until),
      cancelled,
    ]);
    if (active()) {
      if (accepted) {
        res.writeHead(204, {
          "cache-control": "no-store",
          pragma: "no-cache",
          "x-content-type-options": "nosniff",
        });
        res.end();
      } else {
        sendJson(res, 400, { error: "invalid_request" });
      }
    }
  } catch (error) {
    if (active()) {
      const failure = verificationFailure(error);
      sendJson(res, failure.status, { error: failure.code });
    }
  } finally {
    upload.stop();
  }
};

const relayAccess = async (
  req: IncomingMessage,
  res: ServerResponse,
  port: number,
  path: string
) => {
  const session = endpointSession(req, path);
  if (session === null) {
    sendJson(res, 401, { error: "unauthorized" });
    return;
  }
  const parsed = await readRequest(req, res, MAX_ACCESS_REQUEST_BYTES);
  if (parsed === undefined) {
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, UPSTREAM_TIMEOUT_MS);
  req.once("aborted", () => {
    controller.abort();
  });
  res.once("close", () => {
    controller.abort();
  });
  const headers = new Headers({
    accept: "application/json",
    "content-type": "application/json",
  });
  if (session !== "") {
    headers.set("authorization", `Bearer ${session}`);
  }
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      body: parsed.body,
      headers,
      method: "POST",
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      sendJson(res, 502, { error: "access_unavailable" });
      return;
    }
    const body = await responseBody(response, MAX_RESPONSE_BYTES);
    if (body === null) {
      sendJson(res, 502, { error: "access_unavailable" });
      return;
    }
    if (clientClosed(res)) {
      return;
    }
    const upstreamType = response.headers.get("content-type");
    const contentType =
      upstreamType?.split(";", 1)[0]?.trim().toLowerCase() ===
      "application/json"
        ? upstreamType
        : "application/json";
    if (response.status === 204 || response.status === 304) {
      res.writeHead(response.status, {
        "cache-control": "no-store",
        pragma: "no-cache",
        "x-content-type-options": "nosniff",
      });
      res.end();
      return;
    }
    res.writeHead(response.status, {
      "cache-control": "no-store",
      "content-length": body.byteLength,
      "content-type": contentType,
      pragma: "no-cache",
      "x-content-type-options": "nosniff",
    });
    res.end(body);
  } catch {
    if (!clientClosed(res)) {
      sendJson(res, 502, { error: "access_unavailable" });
    }
  } finally {
    clearTimeout(timeout);
  }
};

/** Relays the small, JSON-only access API over the gateway's private loopback connection. */
export const accessRoute = async (
  req: IncomingMessage,
  res: ServerResponse,
  port: number,
  acceptTools: ToolAcceptor | undefined
): Promise<void> => {
  if (req.method !== "POST") {
    res.setHeader("allow", "POST");
    sendJson(res, 405, { error: "method_not_allowed" });
    return;
  }
  const path = req.url;
  if (path === undefined || (!isAccessPath(path) && path !== TOOLS_PATH)) {
    sendJson(res, 404, { error: "not_found" });
    return;
  }
  const upload = toolUpload(req, res);
  if (upload && !upload.active()) {
    upload.stop();
    return;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    upload?.stop();
    sendJson(res, 503, { error: "access_unavailable" });
    return;
  }
  if (upload) {
    await handleTools(req, res, acceptTools, upload);
    return;
  }
  await relayAccess(req, res, port, path);
};

// Count duplicate headers before Node combines or discards their values.
export const managedBearer = (req: IncomingMessage, required: boolean) => {
  const auth = headersFor(req, "authorization");
  if (
    headersFor(req, "content-type")?.length !== 1 ||
    req.headers["content-type"] !== "application/json" ||
    headersFor(req, "content-length")?.length !== 1 ||
    Object.keys(req.headers).some(
      (name) =>
        name === "sec-fetch-site" ||
        [
          "transfer-encoding",
          "content-encoding",
          "upgrade",
          "cookie",
          "origin",
          "x-api-key",
        ].includes(name)
    ) ||
    auth?.length !== (required ? 1 : 0)
  ) {
    return;
  }
  if (!required) {
    return "";
  }
  return /^Bearer (?<session>[A-Za-z0-9_-]{43})$/u.exec(auth[0] ?? "")?.groups
    ?.session;
};

const managedSignIn = Schema.is(
  Schema.Literals(["/access/v1/admin/start", "/access/v1/admin/complete"])
);

// A managed request is sent only through the exchange bound to the
// worker's lease. Never fall back to a loopback address after a lost reply.
export const boundAccessRoute = async (
  req: IncomingMessage,
  res: ServerResponse,
  exchange: AccessExchange,
  acceptTools?: ToolAcceptor
) => {
  res.setHeader("connection", "close");
  const path = req.url;
  // Key administration stays closed until the bound key relay is available.
  if (
    req.method !== "POST" ||
    (!isAccessPath(path) && !managedSignIn(path) && path !== TOOLS_PATH)
  ) {
    sendJson(res, 404, { error: "not_found" });
    return;
  }
  const session = managedBearer(
    req,
    !path.startsWith("/access/v1/device/") && !managedSignIn(path)
  );
  if (session === undefined) {
    sendJson(res, 400, { error: "invalid_request" });
    return;
  }
  if (path === TOOLS_PATH) {
    await managedTools(req, res, acceptTools);
    return;
  }
  const closed = new AbortController();
  res.once("close", () => {
    closed.abort();
  });
  const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(10_000)]);
  const parsed = await readJson(req, MAX_ACCESS_REQUEST_BYTES, signal);
  if ("status" in parsed) {
    sendJson(res, parsed.status, { error: "invalid_request" });
    return;
  }
  await sendExchange(
    res,
    async () =>
      await exchange(
        path,
        parsed.body,
        session === "" ? undefined : session,
        signal
      )
  );
};

const sendExchange = async (
  res: ServerResponse,
  send: () => Promise<Response>
) => {
  let answered = false;
  try {
    const response = await send();
    answered = true;
    if (clientClosed(res)) {
      return;
    }
    if (response.status === 204) {
      res.writeHead(204, { "cache-control": "no-store" });
      res.end();
      return;
    }
    const body = await responseBody(response, MAX_RESPONSE_BYTES);
    if (
      body === null ||
      response.status === 500 ||
      (response.status >= 300 && response.status < 400) ||
      !Schema.is(Schema.JsonObject)(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body))
      )
    ) {
      sendJson(res, 502, { error: "outcome_unknown" });
      return;
    }
    res.writeHead(response.status, {
      "cache-control": "no-store",
      "content-type": "application/json",
      pragma: "no-cache",
      "x-content-type-options": "nosniff",
    });
    res.end(body);
  } catch (error) {
    if (clientClosed(res)) {
      return;
    }
    if (answered || isAccessOutcomeUnknown(error)) {
      sendJson(res, 502, { error: "outcome_unknown" });
    } else {
      res.setHeader("retry-after", 1);
      sendJson(res, 503, { error: "managed_unavailable" });
    }
  }
};

const managedTools = async (
  req: IncomingMessage,
  res: ServerResponse,
  acceptTools: ToolAcceptor | undefined
) => {
  const upload = toolUpload(req, res);
  if (!upload || !upload.active()) {
    return;
  }
  if (Number(req.headers["content-length"]) > MAX_TOOLS_REQUEST_BYTES) {
    upload.stop();
    sendJson(res, 413, { error: "request_too_large" });
    return;
  }
  await handleTools(req, res, acceptTools, upload);
};
