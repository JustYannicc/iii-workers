/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Safe to import into a page. These schemas carry no engine function identifiers.
import * as Schema from "effect/Schema";
import {
  EnrollmentHold,
  ForecastProvider,
  ForecastStage,
  ForecastView,
  LearningSince,
  MinimumFields,
} from "health-contract/forecast-view";
import { PlanningStatusView } from "health-contract/planning-status";
import type { StatusView as sharedView } from "health-contract/view";
import { Incident } from "health-contract/view";

export { Incident, StatusView } from "health-contract/view";

const amount = Schema.NullOr(Schema.Finite);
const time = Schema.NullOr(Schema.Int);
const inventory = {
  healthy: Schema.Int,
  paid: Schema.Int,
  provider: Schema.String,
};

export const ProviderStatus = Schema.Struct({
  ...inventory,
  deficit: amount,
  exhaustionAt: time,
  nextResetAt: time,
  state: Schema.Literals([
    "healthy",
    "low",
    "exhausted",
    "stale",
    "learning",
    "disconnected",
  ]),
  unit: Schema.NullOr(Schema.String),
  /** Accounts left out on purpose, some or all of them: disconnected by an
   * administrator, or because use beyond their plan would be paid. */
  withdrawn: Schema.optionalKey(Schema.Literals(["some", "all"])),
});

const minutes = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60 }));
export const ReadinessHour = Schema.Struct({
  from: Schema.Int,
  to: Schema.Int,
  expected: Schema.Literal(60),
  observed: minutes,
  closed: minutes,
  failed: minutes,
  state: Schema.Literals(["unknown", "not_ready", "mixed", "ready"]),
});
export type ReadinessHour = typeof ReadinessHour.Type;

export const Readiness = Schema.Struct({
  asOf: Schema.Int,
  lastCheckedAt: time,
  fresh: Schema.Boolean,
  hours: Schema.Array(ReadinessHour).check(
    Schema.isMinLength(24),
    Schema.isMaxLength(24)
  ),
});
export type Readiness = typeof Readiness.Type;

export const Status = Schema.Struct({
  planning: Schema.optionalKey(PlanningStatusView),
  readiness: Schema.optionalKey(Readiness),
  asOf: time,
  incidents: Schema.Array(Incident),
  providers: Schema.Array(ProviderStatus),
});
export type Status = typeof Status.Type;

export type StatusView = typeof sharedView.Type;

export const ProjectInput = Schema.Struct({
  teamSizes: Schema.Array(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))
  ).check(Schema.isMaxLength(24)),
});
export type ProjectInput = typeof ProjectInput.Type;

const cause = Schema.optionalKey(
  Schema.Literals(["disconnected", "gap", "unread"])
);

const Plan = Schema.Struct({
  ...MinimumFields,
  limitingWeek: Schema.optionalKey(Schema.Literal("fable")),
  /** Accounts without a weekly limit, in none of the figures. */
  apart: Schema.optionalKey(Schema.Int),
  /** Why there is no exact number. The reason keeps the planner's own words,
   * since the warnings go by them. */
  cause,
  /** What a warning beside an incomplete week is about. Never published. */
  shortLimit: Schema.optionalKey(Schema.Literals(["week", "period", "past"])),
  ...inventory,
  additional: amount,
  baseline: amount,
  bindingAt: time,
  demand: amount,
  monthlyUsd: amount,
  peakGap: amount,
  quality: Schema.Literals(["learning", "ready", "review"]),
  reason: Schema.NullOr(Schema.String),
  required: amount,
  weeklyGap: amount,
});
export const Projection = Schema.Struct({
  enrollment: Schema.optionalKey(EnrollmentHold),
  learningSince: Schema.optionalKey(LearningSince),
  asOf: time,
  enrolled: amount,
  stages: Schema.Array(
    Schema.Struct({
      annualUsd: amount,
      headcount: Schema.Int,
      incrementalMonthlyUsd: amount,
      monthEndUsd: amount,
      providers: Schema.Array(Plan),
    })
  ),
});
export type Projection = typeof Projection.Type;

/** What the planner's thread hands to the worker outside: the published forecast,
 * and what keeps a number away. Only the worker outside knows whether the page
 * that asks can be told. */
export const ThreadForecast = Schema.Struct({
  ...ForecastView.fields,
  stages: Schema.Array(
    Schema.Struct({
      ...ForecastStage.fields,
      providers: Schema.Array(
        Schema.Struct({ ...ForecastProvider.fields, cause })
      ),
    })
  ),
});
