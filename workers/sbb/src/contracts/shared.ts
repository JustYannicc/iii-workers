// What every contract shares: the route each capability needs, the account argument, money, dates
// and a journey. SBB's APIs are for contracted resellers, not for a customer's own account. What its
// website shows a signed-in person is read there; every other function needs an unavailable web or
// phone operation and fails with NeedsAnotherRoute naming it, and what no route can do fails with
// NotPossible. Public timetables and fares are swiss-open-data's.
import { Schema } from "effect";

/** The route each capability needs, by function id, for its handler. */
export const ROUTES = new Map<string, { capability: string; route: string }>();
/** Why a capability cannot be done, by function id. */
export const IMPOSSIBLE = new Map<
  string,
  { capability: string; reason: string }
>();

/** Signing in does not implement the worker's account operations. */
export const WEB =
  "a web operation on sbb.ch that this worker does not support, even after sign-in";
/** The SBB app on the person's own phone, which is where the person is. */
export const PHONE =
  "the SBB app on the person's own phone, which knows where they are";

export const optional = Schema.optionalKey;

export const account = optional(
  Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)).annotate({
    description:
      "Which connected SBB login to use, such as personal. Leave out for the default one.",
  })
);

export const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)
);
/** A day or a time as SBB gives it. */
export const When = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/u
  )
).annotate({
  description:
    "As SBB gives it: a day such as 2026-12-11, or a time such as 2026-12-11T08:32:00+01:00.",
});
export const Iso = Schema.String.annotate({
  description: "A time with its offset, such as 2026-12-11T08:32:00+01:00.",
});
export const Class = Schema.Literals(["first", "second"]);
export const Money = Schema.Struct({
  amount: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  currency: Schema.Literals(["CHF"]),
});

export const needs = (spec: {
  readonly id: string;
  readonly does: string;
  readonly capability: string;
  readonly route: string;
  readonly reads: boolean;
}) => {
  ROUTES.set(spec.id, { capability: spec.capability, route: spec.route });
  return {
    description: `${spec.does} This requires ${spec.route} and currently fails with NeedsAnotherRoute.`,
    id: spec.id,
    readOnly: spec.reads,
  };
};

export const Journey = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  via: optional(Schema.Array(Schema.String)),
  departure: Iso.annotate({
    description: "As swiss-open-data::transit::journeys gave it.",
  }),
});
