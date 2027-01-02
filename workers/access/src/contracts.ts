import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

export const status = defineFunction({
  title: "Check private access",
  id: "access::status",
  description:
    "Check whether the private access worker can reach its active directory.",
  readOnly: true,
  input: Schema.Struct({}),
  output: Schema.Struct({ ready: Schema.Boolean }),
});

export const maxDays = 192;

export class DailyEnrollmentError extends Schema.TaggedError<DailyEnrollmentError>()(
  "DailyEnrollmentError",
  {
    reason: Schema.Literals([
      "invalid_range",
      "range_too_long",
      "incomplete_history",
      "unavailable",
    ]),
  }
) {
  override get message() {
    return this.reason === "range_too_long"
      ? `Request at most ${maxDays} complete day windows.`
      : this.reason;
  }
}

const Window = Schema.Struct({ from: Schema.Finite, to: Schema.Finite });
export type EnrollmentWindow = typeof Window.Type;

export const dailyEnrollment = defineFunction({
  callerBound: true,
  id: "access::enrollment::daily",
  description: `Ledger reads closing pool headcounts for 1 to ${maxDays} ordered, non-overlapping days of 23 to 25 hours. Supply Unix milliseconds on 15-minute boundaries, from inclusive and to exclusive.`,
  internal: true,
  readOnly: true,
  input: Schema.Struct({ windows: Schema.Array(Window) }),
  output: Schema.Struct({
    verified: Schema.Literal(true),
    days: Schema.Array(
      Schema.Struct({
        from: Schema.Int,
        to: Schema.Int,
        total: Schema.NullOr(
          Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
        ),
      })
    ).check(Schema.isMaxLength(maxDays)),
  }),
  error: DailyEnrollmentError,
});
