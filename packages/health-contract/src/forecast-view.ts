// Safe to import into a page. These schemas carry no engine function identifiers.
// The capacity forecast as Watch's planner computes it: per provider, the
// accounts current enrolment and each asked team size need. Only people who
// can reach iii see it, and all of them are administrators.
import * as Schema from "effect/Schema";

export const AdditionLimit = Schema.Literals([8, 20, 35, 50]);
export const maxStageSize = 1000;
export class ForecastAdditionLimit extends Schema.TaggedError<ForecastAdditionLimit>()(
  "ForecastAdditionLimit",
  {
    maxAdded: AdditionLimit,
    message: Schema.Literal("The addition exceeds this pool's forecast limit"),
  }
) {}

const amount = Schema.NullOr(Schema.Finite);
const time = Schema.NullOr(Schema.Int);

/**
 * People to add beyond current enrolment, one stage each and added up: `[8, 12]` plans for current
 * enrolment plus 8, then plus 20. Ascending and distinct.
 */
export const ForecastInput = Schema.Struct({
  // Only clients that understand the wider single-stage limits request them.
  minimumAccounts: Schema.optionalKey(Schema.Literal(true)),
  singleAddition: Schema.optionalKey(Schema.Literal(true)),
  // Only clients that say so when an account is kept apart.
  apart: Schema.optionalKey(Schema.Literal(true)),
  // Only clients that know the reason below.
  largeRequests: Schema.optionalKey(Schema.Literal(true)),
  // Only clients that know the reasons for missing minutes.
  gaps: Schema.optionalKey(Schema.Literal(true)),
  // Only clients that know the reason for a reading no account has room for.
  severalRequests: Schema.optionalKey(Schema.Literal(true)),
  teamSizes: Schema.Array(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maxStageSize }))
  ).check(
    Schema.isMaxLength(8),
    // Fixed words: a refusal never repeats the sizes it refused.
    Schema.makeFilter((sizes) =>
      sizes.every((size, at) => at === 0 || size > (sizes[at - 1] ?? 0))
        ? undefined
        : "Team sizes must be ascending and distinct"
    )
  ),
});

export const quotaReasons = {
  duplicate: "A Claude quota counter is repeated or has conflicting owners",
  unknown: "A Claude quota counter is missing or unknown",
  model: "Claude usage cannot be assigned to one set of eligible routes",
  terms: "Claude limits or eligible routes changed during replay",
  plans: "Competing Claude accounts have different quota counters",
  reset: "Claude quota reset timing or exposure is uncertain",
  stale: "Quota readings are stale",
  enrollment: "Enrollment is unknown during Claude replay",
  weekless: "No Claude account has a weekly limit for all models",
  grown: "The team grew beside an account without a weekly limit",
} as const;

/** An account without a weekly limit is kept apart, and so is its use. */
export const unsizedWithApart =
  "A larger team cannot be sized beside an account without a weekly limit";

/** Whether large requests fit beside each other within five hours changes with
 * their order, so no exact number holds. The week alone gives the least. */
export const largeRequests =
  "This is what the week alone needs. Large requests within five hours can need more accounts, so watch the dial" as const;

/** An account that wasn't read, a restart or a quarter that nobody recorded. */
export const missingMinutes =
  "Some minutes of the last four weeks are missing from the record" as const;

/** The same while an account gives no reading, so the gap goes on. */
export const missingNow =
  "Some minutes of the last four weeks are missing from the record, and an account can't be read now" as const;

/** Use can show only later, all at once. Whether it was one request or several
 * decides if it fits on the accounts, and no reading says that. */
export const severalRequests =
  "One reading shows more five-hour use than the reserve leaves on an account, and can't tell one large request from several" as const;

/** What a client that doesn't know the reason for large requests gets. */
export const notVerified =
  "No feasible account count was verified within the replay bound" as const;

/** The planner's own reasons, word for word: fixed text that carries no figure. */
export const ForecastReason = Schema.Literals([
  "A required peak-window limit is unknown",
  "A required quota limit is unknown",
  ...Object.values(quotaReasons),
  unsizedWithApart,
  largeRequests,
  missingMinutes,
  missingNow,
  severalRequests,
  "Blocked work is not quantified",
  "Current enrollment is unavailable",
  "Fewer than two complete comparable periods are available",
  "Monthly provider costs are incomplete",
  notVerified,
  "Project spend cannot be priced by key count",
  "Quota reset boundaries are ambiguous",
  "Quota windows for the same model cannot be compared",
  "Restore disconnected accounts before sizing more capacity",
  "Shared quota needs a limit review",
  "The capacity reserve is invalid",
]);

export const MinimumFields = {
  exactNotComputed: Schema.optionalKey(Schema.Literal(true)),
  minimumAccounts: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0))
  ),
};

/**
 * One provider at one stage. `baseline`, `demand`, `weeklyGap`, `peakGap` and `bindingAt` are
 * derived from measured usage; Watch decides in one place whether they are published, and sends
 * null while they are not.
 */
export const ForecastProvider = Schema.Struct({
  ...MinimumFields,
  /** Accounts without a weekly limit, in none of the figures. */
  apart: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  limitingWeek: Schema.optionalKey(Schema.Literal("fable")),
  provider: Schema.String,
  paid: Schema.Int,
  healthy: Schema.Int,
  quality: Schema.Literals(["learning", "ready", "review"]),
  reason: Schema.NullOr(ForecastReason),
  required: amount,
  additional: amount,
  monthlyUsd: amount,
  baseline: amount,
  demand: amount,
  weeklyGap: amount,
  peakGap: amount,
  bindingAt: time,
}).check(
  Schema.makeFilter((row) =>
    row.exactNotComputed
      ? row.quality !== "ready" &&
        row.required === null &&
        row.additional === null &&
        row.monthlyUsd === null &&
        (row.minimumAccounts === undefined || row.quality === "review")
      : row.minimumAccounts === undefined
  )
);

export const ForecastStage = Schema.Struct({
  headcount: Schema.Int,
  monthEndUsd: amount,
  incrementalMonthlyUsd: amount,
  annualUsd: amount,
  providers: Schema.Array(ForecastProvider),
});

/** No verified observation, or a verified count with nobody enrolled. */
export const EnrollmentHold = Schema.Literals([
  "unobserved",
  "empty",
  "unverified",
]);
export const LearningSince = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 8_640_000_000_000_000 })
);

/** Stage one is current enrolment; each later stage adds the next asked number of people. */
export const ForecastView = Schema.Struct({
  maxWithMinimum: Schema.optionalKey(Schema.Literal(maxStageSize)),
  maxAdded: Schema.optionalKey(
    Schema.Union([AdditionLimit, Schema.Literal(maxStageSize)])
  ),
  enrollment: Schema.optionalKey(EnrollmentHold),
  learningSince: Schema.optionalKey(LearningSince),
  asOf: time,
  enrolled: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
  stages: Schema.Array(ForecastStage).check(Schema.isMaxLength(9)),
}).check(
  Schema.makeFilter((view) =>
    view.enrolled === null
      ? view.learningSince === undefined &&
        view.asOf === null &&
        view.stages.length === 0
      : view.enrollment === undefined
  )
);
export type Forecast = typeof ForecastView.Type;
