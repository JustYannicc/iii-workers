// What the front door sends the proxy is built here, never copied: a fixed method, the checked
// path, the headers on an allowlist of names, and framing the door decides. A caller's `Connection`
// header removes nothing and adds nothing, and no request shares a connection to the proxy with
// another, so no spelling of a request can make the proxy read a second one.
import type { IncomingMessage } from "node:http";

import { PRIORITY_HEADER } from "./relay-headers.ts";

/**
 * Header names a model client sends that the proxy may read: the key, content negotiation, the
 * vendors' version and feature headers, and the session ids the proxy keeps a conversation on one
 * account by. Taken from what Codex, Claude Code and iii's providers send.
 */
const FORWARDED = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "authorization",
  "chatgpt-account-id",
  "content-type",
  "idempotency-key",
  "openai-beta",
  "openai-organization",
  "openai-project",
  "originator",
  "session-id",
  "session_id",
  "thread-id",
  "user-agent",
  "x-api-key",
  "x-app",
  "x-claude-code-session-id",
  "x-client-request-id",
  "x-session-affinity",
  "x-session-id",
]);

/** Families of vendor headers: Anthropic's, OpenAI's and Codex's, Gemini's, the SDKs' own. */
const FORWARDED_PREFIXES = [
  "anthropic-",
  "x-codex-",
  "x-goog-",
  "x-openai-",
  "x-stainless-",
];

/** A WebSocket handshake's own headers, forwarded on the handshake only. */
const WEBSOCKET = new Set([
  "sec-websocket-extensions",
  "sec-websocket-key",
  "sec-websocket-protocol",
  "sec-websocket-version",
]);

const forwarded = (name: string, websocket: boolean) =>
  FORWARDED.has(name) ||
  FORWARDED_PREFIXES.some((prefix) => name.startsWith(prefix)) ||
  (websocket && WEBSOCKET.has(name));

/**
 * The caller's headers the proxy gets, as a raw list starting with `Host`: only names on the
 * allowlist, never one about framing, the connection or where the request came from.
 */
export const upstreamHeaders = (
  raw: readonly string[],
  host: string,
  websocket = false,
  extensions = true
) => {
  const kept = ["Host", host];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = (raw[i] ?? "").toLowerCase();
    if (!extensions && name === "sec-websocket-extensions") {
      continue;
    }
    if (name !== PRIORITY_HEADER && forwarded(name, websocket)) {
      kept.push(raw[i] ?? "", raw[i + 1] ?? "");
    }
  }
  return kept;
};

/** How a request's body goes to the proxy: none, a length the door states, or chunked. */
export type Framing =
  | { readonly body: "none" }
  | { readonly body: "length"; readonly length: number }
  | { readonly body: "chunked" }
  | { readonly refused: string; readonly status: 400 | 405 };

const DIGITS = /^\d+$/u;

const one = (value: string | string[] | undefined) =>
  Array.isArray(value) ? undefined : value;

/**
 * The framing of a request the door relays. GET carries no body; POST carries the body Node read
 * by the caller's framing, sent on with the door's own `Content-Length` or chunks. Any other
 * method, a GET with a body, or framing Node would not read one way is refused.
 */
export const framingOf = (req: IncomingMessage): Framing => {
  const length = req.headers["content-length"];
  const chunked = req.headers["transfer-encoding"];
  if (req.method === "GET") {
    return chunked === undefined && (length === undefined || length === "0")
      ? { body: "none" }
      : { refused: "a GET carries no body", status: 400 };
  }
  if (req.method !== "POST") {
    return { refused: "only GET and POST are relayed", status: 405 };
  }
  if (chunked !== undefined) {
    return length === undefined && one(chunked)?.toLowerCase() === "chunked"
      ? { body: "chunked" }
      : { refused: "unclear framing", status: 400 };
  }
  const stated = one(length);
  if (stated === undefined) {
    return { body: "length", length: 0 };
  }
  return DIGITS.test(stated)
    ? { body: "length", length: Number(stated) }
    : { refused: "unclear framing", status: 400 };
};

/** The framing headers the door itself puts on the request it sends. */
export const framingHeaders = (framing: Framing): readonly string[] => {
  if ("refused" in framing || framing.body === "none") {
    return [];
  }
  return framing.body === "chunked"
    ? ["Transfer-Encoding", "chunked"]
    : ["Content-Length", String(framing.length)];
};
