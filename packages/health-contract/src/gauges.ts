// A snapshot for the dashboard. No worker identifiers or raw quota windows.
import * as Schema from "effect/Schema";

import {
  EnrollmentHold,
  LearningSince,
  quotaReasons,
} from "./forecast-view.ts";

export const GaugeReason = Schema.Literals(Object.values(quotaReasons));

const percent = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 100 })
);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const provider = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const timing = { observedAt: count, expiresAt: count };

const estimate = Schema.Struct({
  provider,
  ...timing,
  state: Schema.Literals(["limited", "ready"]),
  weeks: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 4 })),
  sparePercent: percent,
  reservePercent: percent,
  distancePoints: percent,
  relation: Schema.Literals(["below", "at", "above"]),
  additional: count,
  additionalAtZero: count,
  bound: Schema.NullOr(Schema.Literals(["weekly", "pre_reset"])),
  window: Schema.NullOr(Schema.Literals(["week", "reset", "minute"])),
  bindingAt: Schema.NullOr(count),
});

export const GaugeRow = Schema.Union([
  estimate,
  Schema.Struct({
    provider,
    state: Schema.Literal("unavailable"),
    observedAt: Schema.NullOr(count),
    reason: Schema.optionalKey(GaugeReason),
    accounts: Schema.optionalKey(
      Schema.Struct({
        measured: count,
        unsupported: Schema.optionalKey(count),
        unknown: count,
      })
    ),
  }),
  Schema.Struct({
    provider,
    state: Schema.Literals(["waiting", "stale", "learning"]),
    observedAt: Schema.NullOr(count),
  }),
]);

export const gaugeViewSchema = <Row extends Schema.Top>(row: Row) =>
  Schema.Struct({
    enrollment: Schema.optionalKey(EnrollmentHold),
    learningSince: Schema.optionalKey(LearningSince),
    providers: Schema.Array(row),
  }).check(
    Schema.makeFilter(
      (view) =>
        view.enrollment === undefined ||
        (view.learningSince === undefined && view.providers.length === 0)
    )
  );

export const GaugeView = gaugeViewSchema(GaugeRow);
export type Gauges = typeof GaugeView.Type;
export type Gauge = typeof GaugeRow.Type;
