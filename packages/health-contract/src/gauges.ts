// A snapshot for the dashboard. No worker identifiers or raw quota windows.
import * as Schema from "effect/Schema";

import { dashboardInputChecks } from "./dashboard-input.ts";
import {
  EnrollmentHold,
  LearningSince,
  quotaReasons,
  severalRequests,
} from "./forecast-view.ts";

const options = Schema.Struct({
  apart: Schema.optionalKey(Schema.Literal(true)),
  accounts: Schema.optionalKey(Schema.Literal(true)),
  bounds: Schema.optionalKey(Schema.Literal(true)),
  gaps: Schema.optionalKey(Schema.Literal(true)),
  largeRequests: Schema.optionalKey(Schema.Literal(true)),
  live: Schema.optionalKey(Schema.Literal(true)),
  severalRequests: Schema.optionalKey(Schema.Literal(true)),
  speed: Schema.optionalKey(Schema.Literal(true)),
  subscriptions: Schema.optionalKey(Schema.Literal(true)),
});
export const GaugeInput: Schema.Codec<typeof options.Type> =
  Schema.StructWithRest(options, [Schema.Record(Schema.String, Schema.Unknown)])
    .check(...dashboardInputChecks(Object.keys(options.fields)))
    .pipe(Schema.decodeTo(options));

export const GaugeReason = Schema.Literals([
  ...Object.values(quotaReasons),
  severalRequests,
]);

const percent = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 100 })
);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const provider = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const timing = { observedAt: count, expiresAt: count };
/** Accounts without a weekly limit, in none of the figures. */
const apart = Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0)));

const estimate = Schema.Struct({
  provider,
  apart,
  ...timing,
  state: Schema.Literals(["limited", "ready"]),
  weeks: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 4 })),
  speed: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 10 }))
  ),
  subscriptions: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  /** Accounts the latest reading could not include. The figures are a bound. */
  accounts: Schema.optionalKey(
    Schema.Struct({ measured: count, unknown: count })
  ),
  upperBound: Schema.optionalKey(Schema.Literal(true)),
  /** Nothing was refused. Minutes are missing from the record. */
  gap: Schema.optionalKey(Schema.Literal(true)),
  /** The order of large requests decides how many accounts are enough. So
   * `additional` and `additionalAtZero` only say whether some are missing, with
   * 0 or 1, and never how many. */
  largeRequests: Schema.optionalKey(Schema.Literal(true)),
  sparePercent: percent,
  reservePercent: percent,
  distancePoints: percent,
  relation: Schema.Literals(["below", "at", "above"]),
  additional: count,
  additionalAtZero: count,
  bound: Schema.NullOr(Schema.Literals(["weekly", "pre_reset"])),
  window: Schema.NullOr(Schema.Literals(["week", "reset", "minute", "fable"])),
  bindingAt: Schema.NullOr(count),
}).check(
  // An exact figure needs every account.
  Schema.makeFilter(
    (row) => row.accounts === undefined || row.upperBound === true
  )
);

export const GaugeRow = Schema.Union([
  estimate,
  Schema.Struct({
    provider,
    apart,
    state: Schema.Literal("unavailable"),
    observedAt: Schema.NullOr(count),
    reason: Schema.optionalKey(GaugeReason),
    accounts: Schema.optionalKey(
      Schema.Struct({
        measured: count,
        disconnected: Schema.optionalKey(count),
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
    projectedAt: Schema.optionalKey(count),
    speedUnavailable: Schema.optionalKey(Schema.Literal(true)),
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

// What a signed-out account looked like before the dial could say so.
const withoutDisconnected = (row: Gauge): Gauge => {
  if (row.state !== "unavailable" || row.accounts?.disconnected === undefined) {
    return row;
  }
  const { accounts: _accounts, ...known } = row;
  return { ...known, observedAt: null };
};

// An older page refuses a reason it doesn't know, and every row with it.
const withoutLateUse = (row: Exclude<Gauge, typeof estimate.Type>): Gauge => {
  if (row.state !== "unavailable" || row.reason !== severalRequests) {
    return row;
  }
  const { reason: _reason, ...known } = row;
  return known;
};

const onlyAsked = (
  { gap, speed, subscriptions, ...ordinary }: typeof estimate.Type,
  input: typeof GaugeInput.Type,
  speedKnown: boolean
) => ({
  ...ordinary,
  ...(input.gaps === true && gap === true && { gap }),
  ...(input.speed === true && speedKnown && speed !== undefined && { speed }),
  ...(input.subscriptions === true &&
    subscriptions !== undefined && { subscriptions }),
});

// Older readers reject every extra key, including optional fields.
export const forGaugeReader = (
  view: Gauges,
  input: typeof GaugeInput.Type
): Gauges => ({
  ...(view.enrollment !== undefined && { enrollment: view.enrollment }),
  ...(view.learningSince !== undefined && {
    learningSince: view.learningSince,
  }),
  ...(input.live === true &&
    view.projectedAt !== undefined && { projectedAt: view.projectedAt }),
  ...(input.live === true &&
    input.speed === true &&
    view.speedUnavailable === true && { speedUnavailable: true as const }),
  providers: view.providers.map((given) => {
    const row = input.gaps === true ? given : withoutDisconnected(given);
    // An older page would take the figures for those of all accounts.
    if ("apart" in row && row.apart !== undefined && input.apart !== true) {
      return {
        provider: row.provider,
        state: "unavailable" as const,
        observedAt: row.observedAt,
        // It may not know the reason either, and would refuse every row.
        ...("reason" in row && row.reason && { reason: quotaReasons.unknown }),
      };
    }
    if (!("sparePercent" in row)) {
      return input.severalRequests === true ? row : withoutLateUse(row);
    }
    // An older page would not say that an account is missing.
    if (row.accounts && !(input.accounts && input.bounds)) {
      return {
        provider: row.provider,
        state: "unavailable" as const,
        observedAt: row.observedAt,
        accounts: row.accounts,
      };
    }
    // An older page would label the bound as an exact reading.
    if (row.upperBound && !input.bounds) {
      return {
        provider: row.provider,
        state: "unavailable" as const,
        observedAt: row.observedAt,
      };
    }
    // An older page would show the 1 as one more account.
    if (row.largeRequests && !input.largeRequests) {
      return {
        provider: row.provider,
        state: "unavailable" as const,
        observedAt: row.observedAt,
      };
    }
    return onlyAsked(row, input, view.speedUnavailable !== true);
  }),
});
