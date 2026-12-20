import * as Schema from "effect/Schema";

/**
 * Reads bounded response bytes for team metering. It retains only token counts and timing
 * flags. When `emit` is supplied, each complete JSON SSE data event is forwarded as text to
 * the current caller and is then discarded.
 */

export interface AnswerUsage {
  readonly input: number | null;
  readonly output: number | null;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly firstTokenMs: number | null;
  readonly generationMs: number | null;
  readonly failed: boolean;
}

interface UsageValues {
  total?: number;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_LINE_BYTES = 256 * 1024;
const MAX_EVENT_BYTES = 256 * 1024;
const encoder = new TextEncoder();
const JsonArray = Schema.Array(Schema.Json);

type JsonObject = typeof Schema.JsonObject.Type;
type JsonValue = Schema.Json;

const isJsonObject = Schema.is(Schema.JsonObject);
const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf]);
// Only ASCII space around a data value is insignificant. A U+FEFF there is
// data, which then fails to parse.
const isJsonSpace = (code: number | undefined) =>
  code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
// One scan from each end, so the cost stays linear in the value.
const withoutAsciiSpace = (text: string) => {
  let start = 0;
  let end = text.length;
  while (start < end && isJsonSpace(text.codePointAt(start))) {
    start += 1;
  }
  while (end > start && isJsonSpace(text.codePointAt(end - 1))) {
    end -= 1;
  }
  return text.slice(start, end);
};

// The events that end a Responses turn for a client that reads only each
// event's JSON. The WebSocket door holds exactly these until the turn settles.
export const responsesEndings = [
  "response.completed",
  "response.failed",
  "response.incomplete",
  "error",
] as const;
const isResponsesEnding = Schema.is(Schema.Literals(responsesEndings));

const objectAt = (
  value: JsonObject | JsonValue | undefined,
  key: string
): JsonObject | undefined => {
  if (!isJsonObject(value)) {
    return undefined;
  }
  const nested = value[key];
  return isJsonObject(nested) ? nested : undefined;
};

const countAt = (record: JsonObject, key: string) => {
  const value = record[key];
  if (
    !Schema.is(Schema.Int)(value) ||
    value < 0 ||
    !Number.isSafeInteger(value)
  ) {
    return;
  }
  return value;
};

const isNonEmptyString = (value: JsonValue | undefined) =>
  Schema.is(Schema.String)(value) && value.length > 0;

const atPath = (value: JsonValue | undefined, keys: readonly string[]) => {
  let current = value;
  for (const key of keys) {
    if (!isJsonObject(current)) {
      return;
    }
    current = current[key];
  }
  return current;
};

const typeOf = (json: JsonObject, eventName: string) => {
  const { type } = json;
  return Schema.is(Schema.String)(type) ? type : eventName;
};

const containsOutput = (json: JsonObject, eventType: string) => {
  if (
    eventType === "response.output_text.delta" ||
    eventType === "response.refusal.delta" ||
    eventType === "response.reasoning_text.delta" ||
    eventType === "response.reasoning_summary_text.delta" ||
    eventType === "response.function_call_arguments.delta"
  ) {
    return isNonEmptyString(json.delta);
  }

  if (eventType === "content_block_delta") {
    const delta = objectAt(json, "delta");
    return (
      isNonEmptyString(delta?.text) ||
      isNonEmptyString(delta?.partial_json) ||
      isNonEmptyString(delta?.thinking) ||
      isNonEmptyString(delta?.signature)
    );
  }

  const { choices } = json;
  if (!Schema.is(JsonArray)(choices)) {
    return false;
  }
  return choices.some((choice) => {
    const delta = objectAt(choice, "delta");
    if (
      isNonEmptyString(delta?.content) ||
      isNonEmptyString(delta?.refusal) ||
      isNonEmptyString(delta?.reasoning_content)
    ) {
      return true;
    }
    const calls = delta?.tool_calls;
    return (
      Schema.is(JsonArray)(calls) &&
      calls.some((call) =>
        isNonEmptyString(atPath(call, ["function", "arguments"]))
      )
    );
  });
};

const isFailureEvent = (json: JsonObject, eventType: string) => {
  if (
    eventType === "error" ||
    eventType === "response.failed" ||
    eventType === "response.incomplete" ||
    eventType === "message_error" ||
    eventType.endsWith(".error") ||
    eventType.endsWith(".failed")
  ) {
    return true;
  }
  if (json.error !== undefined && json.error !== null) {
    return true;
  }
  const status = objectAt(json, "response")?.status ?? json.status;
  return (
    status === "failed" ||
    status === "incomplete" ||
    status === "cancelled" ||
    status === "canceled"
  );
};

const isTerminalEvent = (json: JsonObject, eventType: string) => {
  if (
    eventType === "response.completed" ||
    eventType === "response.failed" ||
    eventType === "response.incomplete" ||
    eventType === "message_stop"
  ) {
    return true;
  }
  const { choices } = json;
  return (
    Schema.is(JsonArray)(choices) &&
    choices.some((choice) => {
      if (!isJsonObject(choice)) {
        return false;
      }
      const finishReason = choice.finish_reason;
      return finishReason !== null && finishReason !== undefined;
    })
  );
};

const usageOf = (json: JsonObject) => {
  const answer =
    objectAt(json, "message") ?? objectAt(json, "response") ?? json;
  return objectAt(answer, "usage") ?? objectAt(json, "usage");
};

/** Extract only the supported usage counters from one whole answer or one event. */
const readUsage = (
  into: UsageValues,
  usage: JsonObject | undefined,
  anthropic: boolean
) => {
  if (usage === undefined) {
    return;
  }

  const input =
    countAt(usage, "input_tokens") ?? countAt(usage, "prompt_tokens");
  const output =
    countAt(usage, "output_tokens") ?? countAt(usage, "completion_tokens");
  const cacheRead =
    countAt(usage, "cache_read_input_tokens") ??
    countAt(objectAt(usage, "input_tokens_details") ?? {}, "cached_tokens") ??
    countAt(objectAt(usage, "prompt_tokens_details") ?? {}, "cached_tokens");
  const cacheWrite = countAt(usage, "cache_creation_input_tokens");

  if (input !== undefined) {
    into.input =
      anthropic && (cacheRead !== undefined || cacheWrite !== undefined)
        ? input + (cacheRead ?? 0) + (cacheWrite ?? 0)
        : input;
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

/** A usage snapshot, for an open response when its socket drops. */
export const responseUsage = (event: JsonObject) => {
  const tokens: UsageValues = {};
  const usage = usageOf(event);
  readUsage(tokens, usage, false);
  if (usage && (tokens.input === undefined || tokens.output === undefined)) {
    const total = countAt(usage, "total_tokens");
    if (total !== undefined) {
      tokens.total = total;
    }
  }
  return {
    // Count an event even when its usage contains only counters we do not expose.
    hasUsage: usage !== undefined && Object.keys(usage).length > 0,
    tokens: Object.keys(tokens).length > 0 ? tokens : undefined,
  };
};

/** A complete WebSocket event. Only a Responses ending can supply the turn's usage. */
export const responseEnding = (event: JsonObject) => {
  if (!isResponsesEnding(event.type) && event.type !== "response.done") {
    return;
  }
  const answer = objectAt(event, "response") ?? event;
  return {
    interrupted:
      event.type === "response.incomplete" &&
      objectAt(answer, "incomplete_details")?.reason === "interrupted",
    failed: isFailureEvent(event, event.type),
    model: Schema.is(Schema.NonEmptyString)(answer.model)
      ? answer.model
      : undefined,
    ...responseUsage(event),
  };
};

// The index of the next SSE line ending, LF or CR, or -1. One forward scan,
// so a stream costs work in proportion to its length.
const lineEnd = (chunk: Uint8Array, from: number) => {
  for (let index = from; index < chunk.length; index += 1) {
    const byte = chunk[index];
    if (byte === 0x0a || byte === 0x0d) {
      return index;
    }
  }
  return -1;
};

/**
 * Observe a response without retaining its body or output text. `path` selects Anthropic's
 * cache-inclusive input accounting. Feed each network chunk once, with its arrival time.
 */
export const observeAnswer = (
  path: string,
  streamed: boolean,
  startedMs: number,
  emit?: (json: string) => void
) => {
  const route = path.split("?", 1)[0] ?? "";
  const anthropic = /(?:^|\/)messages(?:\/|$)/u.test(route);
  const usage: UsageValues = {};
  const decoder = new TextDecoder();
  // Only the stream's opening BOM is dropped, by skipBom. A U+FEFF that
  // starts a later line is part of that line.
  const lineDecoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let bodyBuffer = new Uint8Array(0);
  let bodyBytes = 0;
  let bodyOverflow = false;
  let lineBuffer = new Uint8Array(0);
  let lineBytes = 0;

  let eventData = "";
  let eventBytes = 0;
  let eventDataSeen = false;
  let eventName = "";

  let firstTokenAt: number | undefined;
  let terminalAt: number | undefined;
  let failed = false;
  let terminal = false;
  // Counts a later event contradicted: neither set can be trusted.
  let contradicted = false;
  let finished = false;
  let result: AnswerUsage | undefined;

  // A forwarded Responses client sees only each event's JSON, never its SSE
  // name or the [DONE] marker, so its answer ends only on a Responses ending.
  // The SSE name still counts toward output and failure.
  const forwardedResponses =
    emit !== undefined && /(?:^|\/)responses$/u.test(route);
  const consume = (json: JsonObject, data: string, nowMs: number) => {
    const eventType = typeOf(json, eventName);
    readUsage(usage, usageOf(json), anthropic);
    if (containsOutput(json, eventType) && firstTokenAt === undefined) {
      firstTokenAt = nowMs;
    }
    if (isFailureEvent(json, eventType)) {
      failed = true;
    }
    if (
      forwardedResponses
        ? isResponsesEnding(json.type)
        : isTerminalEvent(json, eventType)
    ) {
      terminal = true;
      terminalAt ??= nowMs;
    }
    if (streamed) {
      emit?.(data);
    }
  };

  let invalid = false;
  const invalidStream = (): never => {
    // An event too large to read after a forwarded Responses ending is
    // malformed too: no count is reported, and the door is told without
    // the payload.
    if (forwardedResponses && terminal && !contradicted) {
      contradicted = true;
      emit?.("{}");
    }
    failed = true;
    invalid = true;
    finished = true;
    throw new Error("Invalid provider event");
  };

  const finishEvent = (nowMs: number) => {
    if (!eventDataSeen) {
      eventName = "";
      return;
    }
    const data = withoutAsciiSpace(eventData);
    if (data === "[DONE]") {
      if (!forwardedResponses) {
        terminal = true;
        terminalAt ??= nowMs;
      }
    } else if (forwardedResponses && terminal) {
      // A forwarded Responses answer ends at its first ending. Any later
      // event, whatever it holds, makes it malformed, and no count it
      // carried or followed is reported. The door sees it too.
      failed = true;
      contradicted = true;
      emit?.(data);
    } else {
      try {
        consume(
          Schema.decodeUnknownSync(Schema.JsonObject)(JSON.parse(data)),
          data,
          nowMs
        );
      } catch {
        invalidStream();
      }
    }
    eventData = "";
    eventBytes = 0;
    eventDataSeen = false;
    eventName = "";
  };

  const processLine = (nowMs: number) => {
    const line = lineDecoder
      .decode(lineBuffer.subarray(0, lineBytes))
      .replace(/\r$/u, "");
    lineBytes = 0;
    if (line === "") {
      finishEvent(nowMs);
      return;
    }
    if (line.startsWith(":")) {
      return;
    }
    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    let value = separator === -1 ? "" : line.slice(separator + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "event") {
      eventName = value;
    } else if (field === "data") {
      const appendedBytes = encoder.encode(value).byteLength;
      const nextBytes = eventBytes + appendedBytes + (eventDataSeen ? 1 : 0);
      if (nextBytes > MAX_EVENT_BYTES) {
        invalidStream();
      }
      eventData += `${eventDataSeen ? "\n" : ""}${value}`;
      eventBytes = nextBytes;
      eventDataSeen = true;
    }
  };

  // SSE ends a line at CR LF, LF or CR alone. The LF of a CR LF pair split
  // across chunks belongs to the line the CR ended.
  let afterCarriageReturn = false;
  let inComment = false;
  // How much of an optional opening UTF-8 BOM may still follow.
  let bomSeen = 0;
  let bomPossible = true;
  const append = (part: Uint8Array) => {
    if (part.length === 0) {
      return;
    }
    const required = lineBytes + part.length;
    if (required > lineBuffer.byteLength) {
      const capacity = Math.min(
        MAX_LINE_BYTES,
        Math.max(required, lineBuffer.byteLength * 2, 1024)
      );
      const next = new Uint8Array(capacity);
      next.set(lineBuffer.subarray(0, lineBytes));
      lineBuffer = next;
    }
    lineBuffer.set(part, lineBytes);
    lineBytes += part.length;
  };
  // A BOM opens the stream and belongs to no line. Returns where the stream
  // proper starts in this chunk.
  const skipBom = (chunk: Uint8Array, from: number) => {
    let at = from;
    while (bomPossible && at < chunk.length) {
      if (chunk[at] !== utf8Bom[bomSeen]) {
        // Not a BOM after all: what was taken starts the first line.
        bomPossible = false;
        append(utf8Bom.subarray(0, bomSeen));
        return at;
      }
      at += 1;
      bomSeen += 1;
      if (bomSeen === utf8Bom.length) {
        bomPossible = false;
      }
    }
    return at;
  };
  const feedStream = (chunk: Uint8Array, nowMs: number) => {
    // An empty chunk carries nothing, not even the end of a CR LF pair.
    if (chunk.length === 0) {
      return;
    }
    let from = skipBom(chunk, afterCarriageReturn && chunk[0] === 0x0a ? 1 : 0);
    afterCarriageReturn = false;
    while (from < chunk.length) {
      const newline = lineEnd(chunk, from);
      const end = newline === -1 ? chunk.length : newline;
      const part = chunk.subarray(from, end);
      // A comment line is dropped as it arrives, so its length never counts.
      if (lineBytes === 0 && !inComment && part[0] === 0x3a) {
        inComment = true;
      }
      if (!inComment && lineBytes + part.length > MAX_LINE_BYTES) {
        invalidStream();
      }
      if (!inComment) {
        append(part);
      }
      if (newline === -1) {
        return;
      }
      if (inComment) {
        inComment = false;
      } else {
        processLine(nowMs);
      }
      from = newline + 1;
      if (chunk[newline] === 0x0d) {
        if (from === chunk.length) {
          afterCarriageReturn = true;
        } else if (chunk[from] === 0x0a) {
          from += 1;
        }
      }
    }
  };

  const feedBody = (chunk: Uint8Array) => {
    if (bodyOverflow) {
      return;
    }
    if (bodyBytes + chunk.byteLength > MAX_BODY_BYTES) {
      bodyBuffer = new Uint8Array(0);
      bodyBytes = 0;
      bodyOverflow = true;
      failed = true;
      return;
    }
    if (chunk.byteLength > 0) {
      const required = bodyBytes + chunk.byteLength;
      if (required > bodyBuffer.byteLength) {
        const capacity = Math.min(
          MAX_BODY_BYTES,
          Math.max(required, bodyBuffer.byteLength * 2, 4096)
        );
        const next = new Uint8Array(capacity);
        next.set(bodyBuffer.subarray(0, bodyBytes));
        bodyBuffer = next;
      }
      bodyBuffer.set(chunk, bodyBytes);
      bodyBytes += chunk.byteLength;
    }
  };

  const feed = (chunk: Uint8Array, nowMs: number) => {
    if (finished) {
      return;
    }
    if (streamed) {
      feedStream(chunk, nowMs);
    } else {
      feedBody(chunk);
    }
  };

  // A final line may have no LF; process it before ending the last SSE
  // event. A forwarded Responses answer reads it even after a failure, since
  // an event after its ending still makes it malformed.
  const endStream = (nowMs: number) => {
    const pending = forwardedResponses ? !invalid : !failed;
    try {
      if (lineBytes > 0 && pending) {
        processLine(nowMs);
      }
      if (pending) {
        finishEvent(nowMs);
      }
    } catch {
      // An invalid final event has already failed the answer; its result
      // still follows.
      failed = true;
    }
  };

  const done = (nowMs: number): AnswerUsage => {
    if (result !== undefined) {
      return result;
    }
    finished = true;
    if (streamed) {
      endStream(nowMs);
      if (!terminal) {
        failed = true;
      }
    } else if (!bodyOverflow) {
      const text = decoder.decode(bodyBuffer.subarray(0, bodyBytes)).trim();
      if (text === "") {
        failed = true;
      } else {
        try {
          const json = Schema.decodeUnknownSync(Schema.JsonObject)(
            JSON.parse(text)
          );
          consume(json, text, nowMs);
          terminal = true;
          terminalAt ??= nowMs;
        } catch {
          failed = true;
        }
      }
    }
    bodyBuffer = new Uint8Array(0);
    lineBuffer = new Uint8Array(0);
    eventData = "";
    // Counts a later event contradicted are not reported at all.
    const reported: UsageValues = contradicted ? {} : usage;
    result = {
      cacheRead: reported.cacheRead ?? null,
      cacheWrite: reported.cacheWrite ?? null,
      failed,
      firstTokenMs:
        firstTokenAt === undefined
          ? null
          : Math.max(0, firstTokenAt - startedMs),
      generationMs:
        firstTokenAt === undefined || terminalAt === undefined
          ? null
          : Math.max(0, terminalAt - firstTokenAt),
      input: reported.input ?? null,
      output: reported.output ?? null,
    };
    return result;
  };

  return { done, feed };
};
