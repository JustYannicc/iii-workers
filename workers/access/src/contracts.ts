import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

export const status = defineFunction({
  id: "access::status",
  description:
    "Check whether the private access worker can reach its active directory.",
  readOnly: true,
  input: Schema.Struct({}),
  output: Schema.Struct({ ready: Schema.Boolean }),
});

export const maxDays = 181;
export const maxTeams = 128;

export class DailyEnrollmentError extends Schema.TaggedError<DailyEnrollmentError>()(
  "DailyEnrollmentError",
  {
    reason: Schema.Literals([
      "invalid_range",
      "range_too_long",
      "incomplete_history",
      "too_many_teams",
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

const DailyTeam = Schema.Struct({
  team: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  enrolled: Schema.Union([
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(3)),
    Schema.Literal("unavailable"),
  ]),
});

export const dailyEnrollment = defineFunction({
  id: "access::enrollment::daily",
  description:
    "Ledger reads closing pool and team headcounts for 1 to 181 ordered, non-overlapping days of 23 to 25 hours. Supply epoch milliseconds, from inclusive and to exclusive.",
  internal: true,
  readOnly: true,
  input: Schema.Struct({ windows: Schema.Array(Window) }),
  output: Schema.Struct({
    days: Schema.Array(
      Schema.Struct({
        from: Schema.Int,
        to: Schema.Int,
        total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        teams: Schema.Array(DailyTeam).check(Schema.isMaxLength(maxTeams)),
      })
    ).check(Schema.isMaxLength(maxDays)),
  }),
  error: DailyEnrollmentError,
});
