import * as Schema from "effect/Schema";

import { TimeZone } from "./time-zone.ts";

const Instant = Schema.String;
const Day = Schema.String;
const Amount = Schema.NullOr(Schema.Finite);
const Count = Schema.Int;
const Counts = Schema.Array(Schema.String);
const Provider = Schema.NullOr(Schema.String);

const Projection = Schema.Struct({
  from: Day,
  through: Day,
  actual: Amount,
  median: Amount,
  low: Amount,
  high: Amount,
});
const Miss = Schema.Struct({
  week: Day,
  predicted: Schema.Finite,
  actual: Schema.Finite,
  error: Schema.Finite,
  share: Amount,
});
const HistoryGap = Schema.Struct({
  week: Day,
  missingDays: Schema.Array(Day),
  unknownDays: Schema.Array(Day),
});
export type UsageHistoryGap = typeof HistoryGap.Type;
const Forecast = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("unavailable"),
    reason: Schema.Literals([
      "invalid-input",
      "insufficient-history",
      "incomplete-history",
      "insufficient-use",
    ]),
    historyGaps: Schema.optionalKey(Schema.Array(HistoryGap)),
    comparableWeeks: Count,
    calculatedAt: Instant,
    timezone: TimeZone,
  }),
  Schema.Struct({
    status: Schema.Literal("available"),
    calculatedAt: Instant,
    timezone: TimeZone,
    method: Schema.Literal(
      "Median of the last 4 full weeks, shaped by day of week"
    ),
    confidence: Schema.Literals(["Low", "Medium", "High"]),
    coverage: Schema.Struct({
      basis: Schema.Literals(["recorded-total", "known-subset"]),
      excludedRequests: Count,
    }),
    interval: Schema.Literal(0.8),
    comparableWeeks: Count,
    trainingWeeks: Schema.Array(Day),
    misses: Schema.Array(Miss),
    thisWeek: Projection,
    nextWeek: Projection,
    month: Projection,
    daily: Schema.Array(
      Schema.Struct({
        day: Day,
        median: Schema.Finite,
        low: Amount,
        high: Amount,
      })
    ),
  }),
]);
export const Forecasts = Schema.Struct({
  calculatedAt: Instant,
  timezone: TimeZone,
  basis: Schema.Literal("recorded-usage"),
  warnings: Counts,
  series: Schema.Array(
    Schema.Struct({
      provider: Provider,
      requests: Forecast,
      tokens: Forecast,
      apiEstimate: Forecast,
      excluded: Schema.Struct({ tokens: Count, apiEstimate: Count }),
    })
  ),
});
const CapacityEntry = Schema.Struct({
  provider: Schema.String,
  windowSeconds: Count,
  status: Schema.Literals(["learning", "estimated", "unavailable"]),
  reasons: Counts,
  history: Schema.Struct({ completedWeeks: Count }),
  points: Schema.Array(Schema.Struct({ at: Count })),
  runsOutAt: Schema.NullOr(Count),
});
export const Capacity = Schema.Struct({
  to: Count,
  windows: Schema.Array(
    Schema.Struct({ provider: Schema.String, windowSeconds: Count })
  ),
  forecasts: Schema.Array(CapacityEntry),
});
export type UsageForecast = typeof Forecast.Type;
export type UsageForecasts = typeof Forecasts.Type;
export type UsageProjection = typeof Projection.Type;
export type UsageMiss = typeof Miss.Type;
export type PoolCapacityHistory = typeof Capacity.Type;
export type CapacityForecast = typeof CapacityEntry.Type;
