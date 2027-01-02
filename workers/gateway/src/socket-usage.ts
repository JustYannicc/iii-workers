import * as Schema from "effect/Schema";

import { present } from "./fields.ts";
import { responsesEndings } from "./team/answer.ts";

type Message = typeof Schema.JsonObject.Type;

export const object = (value: Schema.Json | undefined) =>
  Schema.is(Schema.JsonObject)(value) ? value : undefined;

const count = (value: Schema.Json | undefined) =>
  Schema.is(Schema.Int)(value) && value >= 0 && Number.isSafeInteger(value)
    ? value
    : undefined;

export const responseUsage = (event: Message) => {
  const usage = object(object(event.response)?.usage) ?? object(event.usage);
  if (!usage) {
    return;
  }
  const input = count(usage.input_tokens) ?? count(usage.prompt_tokens);
  const output = count(usage.output_tokens) ?? count(usage.completion_tokens);
  const details =
    object(usage.input_tokens_details) ?? object(usage.prompt_tokens_details);
  const reasoning =
    count(object(usage.output_tokens_details)?.reasoning_tokens) ??
    count(object(usage.completion_tokens_details)?.reasoning_tokens);
  const tokens = present({
    reasoning:
      output !== undefined && (reasoning ?? 0) > 0 ? reasoning : undefined,
    input,
    output,
    cacheRead:
      count(usage.cache_read_input_tokens) ?? count(details?.cached_tokens),
    cacheWrite:
      count(usage.cache_creation_input_tokens) ??
      count(details?.cache_write_tokens),
    total:
      input === undefined || output === undefined
        ? count(usage.total_tokens)
        : undefined,
  });
  return Object.keys(tokens).length ? tokens : undefined;
};

const terminal = Schema.is(
  Schema.Literals([
    ...responsesEndings,
    "response.done",
    "response.cancelled",
    "response.canceled",
  ])
);
export const responseEnding = (event: Message) => {
  if (!terminal(event.type)) {
    return;
  }
  const answer = object(event.response) ?? event;
  const cancelled =
    event.type === "response.cancelled" ||
    event.type === "response.canceled" ||
    answer.status === "cancelled" ||
    answer.status === "canceled";
  return {
    steered: object(answer.incomplete_details)?.reason === "steered",
    interrupted:
      cancelled ||
      (event.type === "response.incomplete" &&
        object(answer.incomplete_details)?.reason === "interrupted"),
    failed:
      event.type === "error" ||
      event.type === "response.failed" ||
      event.type === "response.incomplete" ||
      answer.status === "failed" ||
      answer.status === "incomplete" ||
      Boolean(answer.error) ||
      Boolean(event.error),
    model: Schema.is(Schema.NonEmptyString)(answer.model)
      ? answer.model
      : undefined,
    tokens: responseUsage(event),
  };
};

// Counters are cumulative. A breakdown supersedes a progress total and
// a missing field cannot erase a counter the provider already supplied.
type Snapshot = ReturnType<typeof responseUsage>;
export const combineUsage = (previous: Snapshot, latest: Snapshot) => {
  if (!previous || !latest) {
    return latest ?? previous;
  }
  const combined = { ...previous, ...latest };
  if (combined.input !== undefined && combined.output !== undefined) {
    const { total: _total, ...breakdown } = combined;
    return breakdown;
  }
  return combined;
};

type Ending = ReturnType<typeof responseEnding>;
const decodeObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.JsonObject)
);

export const read = (bytes: Buffer) => {
  try {
    return decodeObject(bytes.toString("utf-8"));
  } catch {
    // A decoder error can contain the message itself.
    return null;
  }
};

export const identifier = (value: Schema.Json | undefined) =>
  Schema.is(Schema.NonEmptyString)(value) && value.trim() ? value : undefined;

export const responseId = (event: Message, response: Message | undefined) =>
  identifier(response?.id) ??
  identifier(event.response_id) ??
  identifier(object(event.error)?.response_id);

export const isPreparation = (id: string, response: Message | undefined) =>
  id.startsWith("resp_prewarm_") || response?.generate === false;

// The proxy can echo an unrelated interruption target on HTTP fallback.
// An unmeasured rejection cannot reserve that ID or consume a queued create.
export const unmatchedEnding = (ending: Ending | undefined, event: Message) =>
  ending !== undefined &&
  !ending.tokens &&
  event.type !== "response.completed" &&
  event.type !== "response.done";
