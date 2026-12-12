import type { DatabaseSync } from "node:sqlite";

import type {
  HistoryStatus,
  UsageForecast,
  UsageForecastResult,
  UsageSummaryBucket,
} from "../history-contract.ts";
import { addUsageDays, usageDay, usageDayStart } from "./calendar.ts";
import { usageForecast } from "./forecast.ts";
import { covers, iso, rangeDays, readDaily } from "./history-queries.ts";
import type { Interval } from "./history-queries.ts";
import type { Prices } from "./prices.ts";
import { bucketGroups } from "./summary-buckets.ts";

const readings = (bucket: UsageSummaryBucket | undefined) => ({
  requests: bucket?.requests ?? 0,
  tokens: bucket === undefined ? 0 : (bucket.details?.tokens.total.sum ?? null),
  cost: bucket === undefined ? 0 : (bucket.details?.apiEstimate.amount ?? null),
  tokensMissing:
    bucket === undefined
      ? 0
      : (bucket.details?.tokens.total.missing ?? bucket.requests),
  costMissing:
    bucket === undefined
      ? 0
      : bucket.requests - (bucket.details?.apiEstimate.pricedRequests ?? 0),
});

const tuneResult = (
  forecast: UsageForecast,
  excluded: number,
  hasHistory: boolean
): UsageForecast => {
  if (forecast.status === "available" && excluded > 0) {
    return {
      ...forecast,
      confidence: "Low",
      coverage: { basis: "known-subset", excludedRequests: excluded },
    };
  }
  if (
    forecast.status === "unavailable" &&
    forecast.reason === "insufficient-history" &&
    hasHistory
  ) {
    return { ...forecast, reason: "incomplete-history" };
  }
  return forecast;
};

export const forecastHistory = (
  db: DatabaseSync | null,
  source: string,
  to: number,
  coverage: readonly Interval[],
  status: HistoryStatus,
  prices: Prices | undefined
): UsageForecastResult => {
  const timeZone = status.timezone;
  const recordedTo = Math.max(0, ...coverage.map((span) => span.to));
  const end = recordedTo > 0 ? Math.min(recordedTo, to) : to;
  // Twelve complete weeks are enough for four weeks of training and eight held-out weeks.
  const window = {
    from: usageDayStart(addUsageDays(usageDay(end, timeZone), -91), timeZone),
    to: end,
  };
  const calculatedAt = iso(end);
  const days = [...rangeDays({ ...window, to: end + 1 }, timeZone)].filter(
    (day) =>
      covers(
        coverage,
        usageDayStart(day, timeZone),
        Math.min(end, usageDayStart(addUsageDays(day, 1), timeZone))
      )
  );
  const rows = db === null ? [] : readDaily(db, source, window, timeZone);
  const all = bucketGroups(rows, window, coverage, prices, timeZone, "all");
  const labs = bucketGroups(rows, window, coverage, prices, timeZone, "lab");
  const groups = [
    { provider: null, buckets: all[0]?.buckets ?? [] },
    ...labs
      .filter(({ lab }) => lab !== "")
      .map(({ lab, buckets }) => ({ provider: lab, buckets })),
  ];
  const series = groups.map(({ provider, buckets }) => {
    const byDay = new Map(
      buckets.map((bucket) => [
        usageDay(Date.parse(bucket.at), timeZone),
        bucket,
      ])
    );
    const values = days.map((day) => ({ day, ...readings(byDay.get(day)) }));
    const excluded = { tokens: 0, apiEstimate: 0 };
    for (const row of values) {
      excluded.tokens += row.tokensMissing;
      excluded.apiEstimate += row.costMissing;
    }
    const run = (key: "requests" | "tokens" | "cost", missing = 0) =>
      tuneResult(
        usageForecast({
          calculatedAt,
          timeZone,
          days: values.map((day) => ({
            day: day.day,
            requests: day.requests,
            value: day[key] === null ? null : Number(day[key]),
          })),
        }),
        missing,
        status.rows > 0
      );
    return {
      provider,
      requests: run("requests"),
      tokens: run("tokens", excluded.tokens),
      apiEstimate: run("cost", excluded.apiEstimate),
      excluded,
    };
  });
  return {
    capacity: null,
    forecasts: {
      basis: "recorded-usage",
      calculatedAt,
      timezone: timeZone,
      warnings: [],
      series,
    },
  };
};
