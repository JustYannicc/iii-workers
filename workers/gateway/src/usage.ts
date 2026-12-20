// The model and token counts of one answer, read from a copy of the bytes the front door relays.
// Only these fields are taken; no text of the request or the answer is kept or logged. Covers
// the shapes the proxy answers in: Anthropic Messages, OpenAI Responses and OpenAI Chat
// Completions, and native Gemini, streamed (server-sent events) or whole.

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

const takeUsage = (into: Usage, usage: Counts) => {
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
  // Use the most recent event's figure; Anthropic's message_delta carries only output.
  if (input !== undefined && input > 0) {
    into.input = input;
  }
  if (output !== undefined) {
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
const take = (into: Usage, json: unknown) => {
  if (!isRecord(json)) {
    return;
  }
  // The answer itself, or the object a stream event wraps it in.
  const answer =
    objectAt(json, "message") ?? objectAt(json, "response") ?? json;
  const model = answer.model ?? answer.modelVersion;
  if (typeof model === "string" && into.model === undefined) {
    into.model = model;
  }
  const native = objectAt(answer, "usageMetadata");
  if (native !== undefined) {
    takeGemini(into, native);
    return;
  }
  const usage = objectAt(answer, "usage") ?? objectAt(json, "usage");
  if (usage !== undefined) {
    takeUsage(into, usage);
  }
};

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * A reader fed the answer's bytes as they pass. `streamed` is true for `text/event-stream`;
 * anything else is read as one JSON body at the end. Feeding never throws.
 */
export const usageReader = (streamed: boolean) => {
  const usage: Usage = {};
  const decoder = new TextDecoder();
  let pending = "";
  let overflow = false;

  const line = (text: string) => {
    if (!text.startsWith("data:")) {
      return;
    }
    const data = text.slice(5).trim();
    // Only events that can carry a model or usage are parsed at all.
    if (!/"(?:usage|model|usageMetadata|modelVersion)"/u.test(data)) {
      return;
    }
    take(usage, parse(data));
  };

  return {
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
              take(usage, part);
            }
          } else {
            take(usage, answer);
          }
        }
      }
      pending = "";
      return usage;
    },
  };
};
