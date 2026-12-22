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
  const tokens = present({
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
