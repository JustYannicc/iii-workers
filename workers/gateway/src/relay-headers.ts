import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

import * as Schema from "effect/Schema";

import { Box } from "./turn-contract.ts";

// Hop-by-hop headers belong to one connection and are not passed on (RFC 9110 7.6.1).
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

// Headers a server may take as where a request came from or was meant for. The front door is the
// only client the proxy sees, so a caller's own say on these is never passed on.
export const FORWARDING = new Set([
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-prefix",
  "x-forwarded-proto",
  "x-forwarded-server",
  "x-host",
  "x-original-host",
  "x-original-url",
  "x-real-ip",
  "x-rewrite-url",
  "x-client-ip",
  "true-client-ip",
  "cf-connecting-ip",
  "x-cluster-client-ip",
  "fastly-client-ip",
]);

const hash = (text: string, length: number) =>
  createHash("sha256").update(text).digest("hex").slice(0, length);

// The front door reads these once, and never passes them to the proxy.
const BOX_HEADER = "x-signalbox-box";
const isBox = Schema.is(Box);
const PRIORITY_HEADER = "x-signalbox-priority";
const isPriority = (
  value: string | undefined
): value is "high" | "normal" | "low" =>
  value === "high" || value === "normal" || value === "low";

/** `rawHeaders` without hop-by-hop ones, repeated headers kept, as Node takes them back. */
export const passOn = (
  raw: readonly string[],
  extra: readonly string[] = []
) => {
  // Headers the Connection header names are hop-by-hop too.
  const named = new Set([
    ...HOP_BY_HOP,
    ...FORWARDING,
    PRIORITY_HEADER,
    BOX_HEADER,
  ]);
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if ((raw[i] ?? "").toLowerCase() === "connection") {
      for (const token of (raw[i + 1] ?? "").split(",")) {
        named.add(token.trim().toLowerCase());
      }
    }
  }
  const kept: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i] ?? "";
    if (!named.has(name.toLowerCase())) {
      kept.push(name, raw[i + 1] ?? "");
    }
  }
  return [...kept, ...extra];
};

export const header = (req: IncomingMessage, name: string) => {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/**
 * Who asked, in which conversation and at which priority, from the request's headers; never a key
 * or text. The conversation headers themselves pass on unchanged: the proxy keeps a conversation on
 * its account by them (session affinity).
 */
interface RelayCaller {
  box?: string;
  client: string;
  conversation: string;
  tool?: string;
  priority?: "high" | "normal" | "low";
}

export const callerOf = (req: IncomingMessage): RelayCaller => {
  const bearer = /^bearer\s+(?<key>.+)$/iu.exec(
    header(req, "authorization") ?? ""
  )?.groups?.key;
  const key = bearer ?? header(req, "x-api-key");
  const client = key === undefined ? "anonymous" : `key-${hash(key.trim(), 6)}`;
  const agent = header(req, "user-agent");
  const tool =
    agent === undefined ? undefined : agent.split(/\s+/u)[0]?.slice(0, 80);
  // Codex sends session-id (and thread-id); Claude Code x-claude-code-session-id; any other caller
  // x-session-id, which the proxy keys a conversation by as well.
  const thread =
    header(req, "x-claude-code-session-id") ??
    header(req, "session-id") ??
    header(req, "x-session-id") ??
    header(req, "thread-id");
  const conversation =
    thread === undefined
      ? `${client}:${tool ?? "unknown"}`
      : `thread-${hash(thread, 16)}`;
  const asked = header(req, PRIORITY_HEADER)?.trim().toLowerCase();
  const priority = isPriority(asked) ? asked : undefined;
  const caller: RelayCaller = { client, conversation };
  const box = header(req, BOX_HEADER);
  if (isBox(box)) {
    caller.box = box;
  }
  if (tool !== undefined) {
    caller.tool = tool;
  }
  if (priority !== undefined) {
    caller.priority = priority;
  }
  return caller;
};

export const pathOf = (url: string | undefined) =>
  (url ?? "/").split("?")[0] ?? "/";
