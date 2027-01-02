// The model and token counts of one answer, read from a copy of the bytes the front door relays.
// Only these fields are taken; no text of the request or the answer is kept or logged. Covers
// the shapes the proxy answers in: Anthropic Messages, OpenAI Responses and OpenAI Chat
// Completions, and native Gemini, streamed (server-sent events) or whole, and the stream of
// Gemini's Interactions API.

import * as Schema from "effect/Schema";

import { Delta, streamedOutput } from "./stream-output.ts";

export interface Usage {
  model?: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** A line or a whole body longer than this is not parsed: usage events are small. */
const MAX_PARSED = 4 * 1024 * 1024;

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const objectAt = (
  value: unknown,
  key: string
): Record<string, unknown> | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }
  const inner = value[key];
  return isRecord(inner) ? inner : undefined;
};

const cacheWriteOf = (usage: NonNullable<ReturnType<typeof objectAt>>) =>
  count(usage.cache_creation_input_tokens) ??
  count(objectAt(usage, "input_tokens_details")?.cache_write_tokens) ??
  count(objectAt(usage, "prompt_tokens_details")?.cache_write_tokens);

type Counts = NonNullable<ReturnType<typeof objectAt>>;

// Gemini reports cumulative counts. Cached content is included in the prompt,
// tool results add input and billed thinking adds output.
const takeGemini = (into: Usage, usage: Counts) => {
  const prompt = count(usage.promptTokenCount);
  const candidates = count(usage.candidatesTokenCount);
  const cached = count(usage.cachedContentTokenCount);
  if (prompt !== undefined) {
    into.input = prompt + (count(usage.toolUsePromptTokenCount) ?? 0);
  }
  if (candidates !== undefined) {
    into.output = candidates + (count(usage.thoughtsTokenCount) ?? 0);
  }
  if (cached !== undefined) {
    into.cacheRead = cached;
  }
};

// The Interactions API names the same counts differently. Cached content is included in the input.
const takeInteraction = (into: Usage, usage: Counts) => {
  const output = count(usage.total_output_tokens);
  const cached = count(usage.total_cached_tokens);
  into.input =
    (count(usage.total_input_tokens) ?? 0) +
    (count(usage.total_tool_use_tokens) ?? 0);
  if (output !== undefined) {
    into.output = output + (count(usage.total_thought_tokens) ?? 0);
  }
  if (cached !== undefined) {
    into.cacheRead = cached;
  }
};

const takeUsage = (into: Usage, usage: Counts, acceptOutput: boolean) => {
  // Anthropic: input_tokens, output_tokens (cumulative on message_delta), cache_*_input_tokens.
  // Responses: input_tokens, output_tokens, input_tokens_details.cached_tokens.
  // Chat Completions: prompt_tokens, completion_tokens, prompt_tokens_details.cached_tokens.
  const input = count(usage.input_tokens) ?? count(usage.prompt_tokens);
  const output = count(usage.output_tokens) ?? count(usage.completion_tokens);
  const cacheRead =
    count(usage.cache_read_input_tokens) ??
    count(objectAt(usage, "input_tokens_details")?.cached_tokens) ??
    count(objectAt(usage, "prompt_tokens_details")?.cached_tokens);
  const cacheWrite = cacheWriteOf(usage);
  // message_start can contain zero placeholders from a translator.
  if (
    input !== undefined &&
    (input > 0 || (acceptOutput && into.input === undefined))
  ) {
    into.input = input;
  }
  if (acceptOutput && output !== undefined) {
    into.output = output;
  }
  if (cacheRead !== undefined) {
    into.cacheRead = cacheRead;
  }
  if (cacheWrite !== undefined) {
    into.cacheWrite = cacheWrite;
  }
};

/** Take what one JSON object (an event, or a whole answer) says about model and tokens. */
const take = (into: Usage, json: unknown, acceptOutput = true) => {
  if (!isRecord(json)) {
    return;
  }
  // The answer itself, or the object a stream event wraps it in.
  const answer =
    objectAt(json, "message") ??
    objectAt(json, "response") ??
    objectAt(json, "interaction") ??
    json;
  const model = answer.model ?? answer.modelVersion;
  if (typeof model === "string" && into.model === undefined) {
    into.model = model;
  }
  const native = objectAt(answer, "usageMetadata");
  if (native !== undefined) {
    takeGemini(into, native);
    return count(native.thoughtsTokenCount);
  }
  const usage = objectAt(answer, "usage") ?? objectAt(json, "usage");
  if (usage === undefined) {
    return;
  }
  if (count(usage.total_input_tokens) !== undefined) {
    takeInteraction(into, usage);
    return count(usage.total_thought_tokens);
  }
  takeUsage(into, usage, acceptOutput);
  return (
    count(objectAt(usage, "output_tokens_details")?.reasoning_tokens) ??
    count(objectAt(usage, "completion_tokens_details")?.reasoning_tokens)
  );
};

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const isDelta = Schema.is(Delta);
const failure = (type: string) =>
  type === "error" || type === "response.failed";

/**
 * A reader fed the answer's bytes as they pass. `streamed` is true for `text/event-stream`;
 * anything else is read as one JSON body at the end. Feeding never throws.
 */
export const usageReader = (
  streamed: boolean,
  { messages = false, countDeltas = false } = {}
) => {
  const usage: Usage = {};
  const decoder = new TextDecoder();
  let pending = "";
  let overflow = false;

  let event = "";
  let failed = false;
  const output = streamedOutput();
  let reasoning = 0;
  const observe = (json: unknown, acceptOutput = true) => {
    reasoning = Math.max(reasoning, take(usage, json, acceptOutput) ?? 0);
  };
  const line = (text: string) => {
    if (text === "") {
      event = "";
      return;
    }
    if (text.startsWith("event:")) {
      event = text.slice(6).trim();
      failed ||= failure(event);
      return;
    }
    if (!text.startsWith("data:")) {
      return;
    }
    const data = text.slice(5).trim();
    if (
      !countDeltas &&
      !/"(?:usage|model|usageMetadata|modelVersion|error|response\.failed)"/u.test(
        data
      )
    ) {
      return;
    }
    const json = parse(data);
    if (!isRecord(json)) {
      return;
    }
    const type = Schema.is(Schema.String)(json.type) ? json.type : event;
    failed ||= failure(type) || objectAt(json, "error") !== undefined;
    if (countDeltas && isDelta(json)) {
      output.add(type, json);
    }
    // Anthropic's message_start output is a placeholder, even when non-zero.
    const acceptOutput = messages
      ? type === "message_delta"
      : type !== "message_start";
    observe(json, acceptOutput);
  };

  return {
    get reasoning() {
      return reasoning;
    },
    get failed() {
      return failed;
    },
    get cancellation() {
      return output.count(usage.output, reasoning);
    },
    feed: (chunk: Uint8Array) => {
      if (overflow) {
        return;
      }
      pending += decoder.decode(chunk, { stream: true });
      if (!streamed) {
        if (pending.length > MAX_PARSED) {
          overflow = true;
          pending = "";
        }
        return;
      }
      let newline = pending.indexOf("\n");
      while (newline !== -1) {
        line(pending.slice(0, newline).replace(/\r$/u, ""));
        pending = pending.slice(newline + 1);
        newline = pending.indexOf("\n");
      }
      if (pending.length > MAX_PARSED) {
        pending = "";
      }
    },
    /** What was read, once the answer has ended. */
    done: (): Usage => {
      if (!overflow) {
        pending += decoder.decode();
        if (streamed) {
          line(pending.trim());
        } else if (pending.trim() !== "") {
          const answer = parse(pending);
          if (Array.isArray(answer)) {
            // Native streamGenerateContent without alt=sse is a JSON array.
            for (const part of answer) {
              observe(part);
            }
          } else {
            observe(answer);
          }
        }
      }
      pending = "";
      return usage;
    },
  };
};
