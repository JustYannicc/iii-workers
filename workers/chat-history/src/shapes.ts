// What the handlers share: stored records as the contracts return them, and the filter an input's
// source and dates make.
import { Effect } from "effect";

import { InvalidDate } from "./contracts.ts";
import type { Source } from "./history.ts";
import type { Filter, Stored } from "./tables.ts";

export const iso = (millis: number) => new Date(millis).toISOString();

export const info = (conversation: Stored) => ({
  archived: conversation.archived,
  conversationId: conversation.id,
  createdAt: iso(conversation.createdAt),
  messages: conversation.messages,
  source: conversation.source,
  title: conversation.title,
  updatedAt: iso(conversation.updatedAt),
  url: conversation.url,
});

/** A date, or a date and time with an optional offset: ISO 8601 as the contracts promise. */
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?<offset>Z|[+-]\d{2}:\d{2})?)?$/u;

/** Unix milliseconds of an ISO 8601 date; a time without an offset is UTC, as a date alone is. */
const when = (field: string, value: string | undefined) => {
  if (value === undefined) {
    return Effect.succeed(null);
  }
  const match = ISO_DATE.exec(value);
  const utc =
    match !== null && value.includes("T") && match.groups?.offset === undefined
      ? `${value}Z`
      : value;
  const millis = match === null ? Number.NaN : Date.parse(utc);
  // Date.parse rolls 2026-02-30 over into March; a date that does not come back as given is not one.
  const real =
    !Number.isNaN(millis) &&
    new Date(Date.parse(`${value.slice(0, 10)}T00:00:00Z`))
      .toISOString()
      .startsWith(value.slice(0, 10));
  return real
    ? Effect.succeed(millis)
    : Effect.fail(new InvalidDate({ field, given: value }));
};

/** The filter an input's source, after and before make. */
export const filterOf = (input: {
  readonly source?: Source;
  readonly after?: string;
  readonly before?: string;
}) =>
  Effect.gen(function* filter() {
    return {
      after: yield* when("after", input.after),
      before: yield* when("before", input.before),
      sources: input.source === undefined ? null : [input.source],
    } satisfies Filter;
  });
