import * as Schema from "effect/Schema";
import { Unmeasured } from "health-contract/view";
import { defineFunction } from "iii-effect/contract";

import { ProviderStatus } from "./report.ts";

export { GaugeFailure, gauges } from "health-contract/gauge-source";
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

const window = Schema.Struct({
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
  windows: Schema.Array(window).check(Schema.isMaxLength(12)),
});
export const RecordedMinute = Schema.Struct({
  at: count,
  regular: Schema.optionalKey(Schema.Boolean),
  unmeasured: Schema.optionalKey(Unmeasured),
  unavailable: Schema.optionalKey(Schema.Literal(true)),
  routes: Schema.Array(
    Schema.Struct({
      ...route.fields,
      unavailable: Schema.optionalKey(Schema.Literal(true)),
    })
  ),
});
const minute = Schema.Struct({
  at: count,
  routes: Schema.Array(route).check(Schema.isMaxLength(64)),
});

export const runway = defineFunction({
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
