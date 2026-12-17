/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Safe to import into a page. These schemas carry no engine function identifiers.
import * as Schema from "effect/Schema";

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
});

export const Incident = Schema.Struct({
  kind: Schema.String,
  openedAt: Schema.Int,
  provider: Schema.String,
  severity: Schema.Literals(["warning", "critical"]),
  updatedAt: Schema.Int,
});

export const Status = Schema.Struct({
  asOf: time,
  incidents: Schema.Array(Incident),
  providers: Schema.Array(ProviderStatus),
});
export type Status = typeof Status.Type;

export const ProjectInput = Schema.Struct({
  teamSizes: Schema.Array(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))
  ).check(Schema.isMaxLength(24)),
});
export type ProjectInput = typeof ProjectInput.Type;

const Plan = Schema.Struct({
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
