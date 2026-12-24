// A reading belongs to one connection. It may name a balance, an allowance or
// both. An included allowance need not be a cap (a team can buy more credits).
import * as Schema from "effect/Schema";

import { defineFunction } from "./contract.ts";

const amount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const instant = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(8_640_000_000_000_000)
);

export const LimitReading = Schema.Struct({
  observed_at: instant.annotate({
    description: "When the vendor answered, in Unix milliseconds.",
  }),
  unit: Schema.Literals(["credits", "requests", "bytes", "aliases", "usd"]),
  included: Schema.optionalKey(amount),
  limit: Schema.optionalKey(amount),
  used: Schema.optionalKey(amount),
  remaining: Schema.optionalKey(amount),
  period_end: Schema.optionalKey(instant),
  resets_at: Schema.optionalKey(instant),
});

/** Connect supplies a random cache label, never an account id or a credential. */
export const limitsContract = (worker: string) =>
  defineFunction({
    // Its handler answers Connect alone.
    callerBound: true,
    description:
      "The latest limits already reported for this connection. Only Connect reads these. Never contacts the provider.",
    id: `${worker}::limits`,
    input: Schema.Struct({ scope: Schema.String.check(Schema.isUUID()) }),
    internal: true,
    observable: false,
    output: Schema.Struct({
      readings: Schema.Array(LimitReading).check(Schema.isMaxLength(16)),
    }),
    readOnly: true,
  });
