import type { IncomingMessage } from "node:http";

import * as Schema from "effect/Schema";

import { readBodyBytes } from "../request-body.ts";
import { copiedField, unsupportedField } from "./request-fields.ts";
import type { RefusedField } from "./request-fields.ts";
import { forbidden } from "./request-positions.ts";

export type Operation =
  | "/v1/responses"
  | "/v1/chat/completions"
  | "/v1/messages";

export const operation = (url: string | undefined): Operation | undefined => {
  if (url === "/v1/messages?beta=true") {
    return "/v1/messages";
  }
  return url === "/v1/responses" ||
    url === "/v1/chat/completions" ||
    url === "/v1/messages"
    ? url
    : undefined;
};

export { bodyLimit } from "../request-body.ts";

const jsonMedia = /^application\/json(?:;\s*charset=utf-8)?$/iu;

export const readBody = async (req: IncomingMessage) => {
  if (
    !jsonMedia.test(req.headers["content-type"] ?? "") ||
    req.headers["content-encoding"] !== undefined
  ) {
    return;
  }
  return await readBodyBytes(req);
};

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.JsonObject)
);
const name = Schema.is(
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
);

export interface Inference {
  readonly path: Operation;
  readonly model: string;
  readonly bytes: number;
  readonly affinity: string | undefined;
  readonly body: (canonical: string) => Uint8Array;
}

// Claude Code names its conversation in headers, not in the body. A subagent
// shares the session's ID but has a prompt cache of its own, so its turns must
// not move the main conversation. The router only stores a keyed digest.
export const claudeConversation = ({
  headers,
}: Pick<IncomingMessage, "headers">): string | undefined => {
  const session = headers["x-claude-code-session-id"];
  return name(session)
    ? JSON.stringify([session, headers["x-claude-code-agent-id"] ?? null])
    : undefined;
};

const invalidGeneration = (
  path: Operation,
  value: typeof Schema.JsonObject.Type
) =>
  (value.generate !== undefined && value.generate !== true) ||
  value.prompt !== undefined ||
  value.store === true ||
  value.background === true ||
  forbidden(path, value);

export const parseInference = (
  path: Operation,
  bytes: Buffer,
  websocket: boolean,
  onUnsupported?: (field: RefusedField | "previous_response_id") => void
): Inference | undefined => {
  try {
    const value = decode(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    );
    if (websocket && value.type !== "response.create") {
      return undefined;
    }
    // The proxy cannot preserve a preparation. Never rebuild it as a generation.
    if (value.generate === false) {
      onUnsupported?.("generate");
      return undefined;
    }
    // Only ask for full history if that would be the sole change needed.
    // The delta itself must never reach dispatch.
    const delta = websocket && name(value.previous_response_id);
    const check = delta ? { ...value, previous_response_id: null } : value;
    if (!name(value.model) || invalidGeneration(path, check)) {
      return undefined;
    }
    const field = unsupportedField(value, websocket);
    if (field !== undefined) {
      onUnsupported?.(field);
      return undefined;
    }
    if (delta) {
      onUnsupported?.("previous_response_id");
      return undefined;
    }
    // Re-encode once from the parsed object. A duplicate or differently escaped
    // model field can never make the proxy see a different dispatch target.
    const content = Object.fromEntries(
      Object.entries(value).filter(([key]) => copiedField(key))
    );
    if (path !== "/v1/messages") {
      content.store = false;
    }
    if (websocket) {
      content.stream = true;
    }
    if (path === "/v1/chat/completions" && content.stream === true) {
      content.stream_options = { include_usage: true };
    }
    return {
      affinity: name(value.prompt_cache_key)
        ? value.prompt_cache_key
        : undefined,
      body: (model) => Buffer.from(JSON.stringify({ ...content, model })),
      bytes: bytes.length,
      model: value.model,
      path,
    };
  } catch {
    return undefined;
  }
};
