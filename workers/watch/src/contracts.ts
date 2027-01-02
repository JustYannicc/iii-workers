import * as Schema from "effect/Schema";
import { Unmeasured } from "health-contract/view";
import { defineFunction } from "iii-effect/contract";

import { ProviderStatus } from "./report.ts";

export {
  claudeWeeks,
  ClaudeWeeksFailure,
} from "health-contract/claude-weeks-source";
export {
  liveLimits,
  LiveLimitsFailure,
} from "health-contract/live-limits-source";
export { GaugeFailure, gauges } from "health-contract/gauge-source";
export {
  planningStatus,
  PlanningStatusFailure,
} from "health-contract/planning-status-source";
export { status, StatusRefused } from "health-contract/status";
export {
  forecast,
  ForecastBusy,
  ForecastRefused,
  ForecastUnavailable,
} from "health-contract/forecast";

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const positive = Schema.Int.check(Schema.isGreaterThan(0));
const label = Schema.NonEmptyString.check(Schema.isMaxLength(128));

export const ClaudeWindow = Schema.Literals([
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_oauth_apps",
  "seven_day_cowork",
  "seven_day_fable",
]);
export const recordedWindow = Schema.Struct({
  bucket: label,
  cadence: Schema.optionalKey(
    Schema.Literals(["fixed", "calendar_month", "calendar_day"])
  ),
  timeZone: Schema.optionalKey(label),
  kind: Schema.Literals(["quota", "rate", "spend"]),
  limit: Schema.NullOr(positive),
  observedAt: count,
  periodMs: Schema.NullOr(positive),
  remaining: count,
  reserved: count,
  resetAt: Schema.NullOr(count),
  shared: Schema.Boolean,
  unit: label,
  claudeWindow: Schema.optionalKey(ClaudeWindow),
});

const route = Schema.Struct({
  account: label,
  billing: Schema.Literals(["metered", "quota"]),
  connected: Schema.Boolean,
  healthy: Schema.Boolean,
  maxStreams: positive,
  model: label,
  observedAt: count,
  provider: label,
  streams: count,
  windows: Schema.Array(recordedWindow).check(Schema.isMaxLength(12)),
});
// Future hold kinds remain unavailable to routing without turning into a
// sign-in alarm. A known renewal always identifies exactly one occurrence.
const hold = Schema.Struct({
  kind: label,
  occurrence: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
  ),
}).check(
  Schema.makeFilter(
    (h) => h.kind !== "needs_reconciliation" || h.occurrence !== undefined
  )
);
export const recordedRoute = Schema.Struct({
  ...route.fields,
  hold: Schema.optionalKey(hold),
  unavailableReason: Schema.optionalKey(Schema.Literal("writer_unconfirmed")),
  unavailable: Schema.optionalKey(Schema.Literal(true)),
});
export const RecordedMinute = Schema.Struct({
  at: count,
  regular: Schema.optionalKey(Schema.Boolean),
  unmeasured: Schema.optionalKey(Unmeasured),
  unavailable: Schema.optionalKey(Schema.Literal(true)),
  routes: Schema.Array(recordedRoute),
});
const minute = Schema.Struct({
  at: count,
  routes: Schema.Array(route).check(Schema.isMaxLength(64)),
});

export const runway = defineFunction({
  title: "Work out when a limit is reached",
  description:
    "Replay anonymous minute readings for one provider. Times are UTC milliseconds. This simulation cannot change an account or raise an alert.",
  error: Schema.Never,
  id: "watch::runway",
  input: Schema.Struct({
    history: Schema.Array(minute).check(Schema.isMaxLength(121)),
    now: count,
    provider: label,
  }),
  output: ProviderStatus,
  readOnly: true,
});
