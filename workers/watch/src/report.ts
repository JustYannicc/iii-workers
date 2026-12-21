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
  readiness: Schema.optionalKey(Readiness),
  asOf: time,
  incidents: Schema.Array(Incident),
  providers: Schema.Array(ProviderStatus),
});
export type Status = typeof Status.Type;

const IncidentView = Schema.Struct({
  kind: Schema.Literals(["readings", "disconnected", "heartbeat"]),
  openedAt: Schema.Null,
  provider: Schema.String,
  severity: Incident.fields.severity,
  updatedAt: Schema.Null,
});

const ProviderView = Schema.Struct({
  ...inventory,
  level: Schema.Literals(["ok", "tight", "exhausted", "unknown"]),
  nextResetAt: time,
  deficit: Schema.Null,
  exactAt: Schema.Null,
  exhaustionAt: Schema.Null,
  unit: Schema.Null,
});

/**
 * Publish the capture quarter, provider, connected and paid account
 * counts, coarse level, calendar reset quarter and independent health
 * incidents with null times. The forecast fields deficit, exactAt,
 * exhaustionAt and unit are always null. A frozen reading combined
 * with a day total can reveal one person’s draw.
 */
export const StatusView = Schema.Struct({
  asOf: time,
  incidents: Schema.Array(IncidentView),
  providers: Schema.Array(ProviderView),
});
export type StatusView = typeof StatusView.Type;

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
