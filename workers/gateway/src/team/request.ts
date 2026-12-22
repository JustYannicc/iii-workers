import type { IncomingMessage } from "node:http";

import * as Schema from "effect/Schema";

import { readBodyBytes } from "../request-body.ts";

export type Operation =
  | "/v1/responses"
  | "/v1/chat/completions"
  | "/v1/messages";

export const operation = (url: string | undefined): Operation | undefined =>
  url === "/v1/responses" ||
  url === "/v1/chat/completions" ||
  url === "/v1/messages"
    ? url
    : undefined;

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
const record = Schema.is(Schema.JsonObject);
const name = Schema.is(
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
);

// A shared account cannot authorize references to an earlier request, uploaded
// file, stored prompt or hosted execution environment.
const references = new Set([
  "previous_response_id",
  "conversation",
  "file_id",
  "vector_store_ids",
  "container_id",
  "assistant_id",
  "thread_id",
  "mcp_servers",
  "session_id",
  "prompt_id",
]);

const forbidden = (value: Schema.Json, depth = 0): boolean => {
  if (depth > 64) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some((item: Schema.Json) => forbidden(item, depth + 1));
  }
  if (!record(value)) {
    return false;
  }
  if (
    value.type === "item_reference" ||
    (value.type === "file" && value.id !== undefined)
  ) {
    return true;
  }
  return Object.entries(value).some(
    ([key, field]) =>
      (references.has(key) && field !== null) || forbidden(field, depth + 1)
  );
};

const clientTools = (tools: Schema.Json | undefined): boolean =>
  tools === undefined ||
  (Array.isArray(tools) &&
    tools.every(
      (tool: Schema.Json) =>
        record(tool) &&
        (tool.type === undefined ||
          tool.type === "function" ||
          tool.type === "custom" ||
          (tool.type === "namespace" && clientTools(tool.tools)))
    ));

const fields = new Set([
  "input",
  "messages",
  "instructions",
  "system",
  "stream",
  "stream_options",
  "tool_choice",
  "tools",
  "parallel_tool_calls",
  "response_format",
  "text",
  "max_tokens",
  "max_output_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "top_k",
  "stop",
  "stop_sequences",
  "seed",
  "frequency_penalty",
  "presence_penalty",
  "reasoning",
  "reasoning_effort",
  "include",
  "truncation",
  "thinking",
  "output_config",
  "cache_control",
  "verbosity",
  "logprobs",
  "top_logprobs",
  "logit_bias",
]);

export interface Inference {
  readonly path: Operation;
  readonly model: string;
  readonly bytes: number;
  readonly affinity: string | undefined;
  readonly body: (canonical: string) => Uint8Array;
}

export type UnsupportedOperation =
  | "prepare_unsupported"
  | "compaction_unsupported";

const invalidGeneration = (value: typeof Schema.JsonObject.Type) =>
  (value.generate !== undefined && value.generate !== true) ||
  value.prompt !== undefined ||
  value.store === true ||
  value.background === true ||
  forbidden(value) ||
  !clientTools(value.tools);

export const parseInference = (
  path: Operation,
  bytes: Buffer,
  websocket: boolean,
  onUnsupported?: (code: UnsupportedOperation) => void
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
      onUnsupported?.("prepare_unsupported");
      return undefined;
    }
    if (!name(value.model) || invalidGeneration(value)) {
      return undefined;
    }
    // Removing a summary-only request's compaction field would start a generation.
    if (value.compaction !== undefined && value.compaction !== null) {
      onUnsupported?.("compaction_unsupported");
      return undefined;
    }
    // Re-encode once from the parsed object. A duplicate or differently escaped
    // model field can never make the proxy see a different dispatch target.
    const content = Object.fromEntries(
      Object.entries(value).filter(([key]) => fields.has(key))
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
