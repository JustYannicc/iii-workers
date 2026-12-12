/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes callers import from one place; a schema and its type share a name. */
// What every Withings contract shares: its failures, the account field, and the pieces of input
// and output several functions take.
import { Schema } from "effect";
import { Instant, LocalDate } from "health/backend";

import { service } from "../service.ts";

/** Withings answered, and its `status` said no: a bad parameter, a rate limit, a timeout. */
export class WithingsRefused extends Schema.TaggedError<WithingsRefused>()(
  "WithingsRefused",
  { reason: Schema.String, status: Schema.Int }
) {
  override get message() {
    return `Withings refused the request (status ${this.status}): ${this.reason}`;
  }
}

/** A span the function cannot ask Withings for: Withings answers at most 24 hours at once. */
export class RangeRefused extends Schema.TaggedError<RangeRefused>()(
  "RangeRefused",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}

/** Connect offers no Withings sign-in, so nothing was asked of Withings. */
export class SignInNotOffered extends Schema.TaggedError<SignInNotOffered>()(
  "SignInNotOffered",
  {
    reason: Schema.String.annotate({
      description: "What connect lacks for a Withings sign-in.",
    }),
  }
) {
  override get message() {
    return this.reason;
  }
}

/** Withings' status for too many requests: 120 a minute for the whole app. */
export const RATE_LIMITED = 601;

/** What any Withings function that asks Withings can fail with. */
export const Failure = Schema.Union([
  SignInNotOffered,
  ...service.Failure.members,
  WithingsRefused,
]);
export type Failure = typeof Failure.Type;

export const { account } = service;

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

export const Numbers = Schema.Record(Schema.String, Schema.Finite).annotate({
  description:
    "Withings' own numbers by its own names; a field the account's plan does not include is absent.",
});

export const Paging = {
  more: Schema.Boolean.annotate({
    description: "Whether another page follows.",
  }),
  offset: optional(Schema.Int, "Pass as offset for the next page."),
};

export const pageInput = {
  offset: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    "The offset of the previous page, to read on."
  ),
};

export const days = {
  from: LocalDate.annotate({
    description: "The first day, in the account's own time zone.",
  }),
  to: LocalDate.annotate({ description: "The last day, included." }),
};

export const span = {
  end: Instant.annotate({
    description: "The end, at most 24 hours after start.",
  }),
  start: Instant,
};

export const timeZone = optional(Schema.String, "The record's IANA time zone.");

export const device = Schema.String.annotate({
  description:
    "The device that made it, by name, such as Sleep Analyzer; data Withings imported from another app is named for that app's tracker, such as GoogleFit tracker.",
});
