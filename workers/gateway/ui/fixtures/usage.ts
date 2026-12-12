import type {
  HistoryStatus,
  UsageAccountPage,
  UsageForecastResult,
  UsageOverview,
  UsageRange,
  UsageSeries,
} from "../../src/history-contract.ts";
import { calendarDays } from "../src/pool/summary-model.ts";
import {
  addUsageDays,
  usageDay,
  usageDayStart,
  usageWeekday,
} from "../src/pool/usage-calendar.ts";
import { usageForecast } from "../src/pool/usage-forecast.ts";
import {
  dailyBuckets,
  firstAt,
  fixtureAccounts,
  fixtureDays,
  fixtureRows,
  groups,
  importedRows,
  labs,
  lastImportAt,
  liveRows,
  sources,
  stamp,
} from "./usage-rows.ts";

type Scenario = "recorded" | "empty";

export const statusFixture = function statusFixture(
  scenario: Scenario = "recorded"
): HistoryStatus {
  if (scenario === "empty") {
    return {
      timezone: "UTC",
      firstAt: null,
      lastAt: null,
      lastImportAt: null,
      rows: 0,
      importedRows: 0,
      liveRows: 0,
      sources: [],
    };
  }
  return {
    timezone: "UTC",
    firstAt,
    lastAt: stamp(),
    lastImportAt,
    rows: importedRows + liveRows,
    importedRows,
    liveRows,
    sources,
  };
};

const heatmap = function heatmap(
  range: UsageRange,
  scenario: Scenario
): UsageOverview["heatmap"] {
  const rows = scenario === "empty" ? [] : fixtureRows(range);
  const cells = [null, ...labs].flatMap((provider) => {
    const totals = Array.from({ length: 7 }, () => ({
      requests: 0,
      tokens: 0,
      days: new Set<string>(),
    }));
    for (const row of rows) {
      if (provider !== null && row.provider !== provider) {
        continue;
      }
      const entry = totals[usageWeekday(row.day)];
      if (entry === undefined) {
        continue;
      }
      entry.requests += row.bucket.requests;
      entry.tokens += Number(row.bucket.details?.tokens.total.sum);
      entry.days.add(row.day);
    }
    const weights = Array.from(
      { length: 24 },
      (_, time) =>
        0.03 +
        Math.max(0, 1 - Math.abs(time - 14) / 8) * (1 + ((time * 11) % 9) / 20)
    );
    const sum = weights.reduce((a, b) => a + b, 0);
    return totals.flatMap((entry, weekday) =>
      entry.days.size === 0
        ? []
        : weights.map((weight, hour) => {
            const requests = Math.round((entry.requests * weight) / sum);
            return {
              provider,
              weekday,
              hour,
              requests,
              sampleHours: entry.days.size,
              tokens: {
                sum: String(Math.round((entry.tokens * weight) / sum)),
                known: requests,
                missing: 0,
              },
            };
          })
    );
  });
  return {
    ...range,
    basis: "recorded-usage",
    status: cells.length > 0 ? "available" : "unavailable",
    cells,
  };
};

export const overviewFixture = function overviewFixture(
  range: UsageRange,
  scenario: Scenario = "recorded"
): UsageOverview {
  const days = calendarDays(range.from, range.to).length;
  const prevStart = addUsageDays(
    usageDay(Date.parse(range.from), "UTC"),
    -days
  );
  const previous = {
    from: new Date(usageDayStart(prevStart, "UTC")).toISOString(),
    to: range.from,
  };
  const status = statusFixture(scenario);
  const empty = scenario === "empty";
  const to = Date.parse(range.to);
  return {
    ...range,
    previous,
    readFrom: previous.from,
    asOf: range.to,
    retainedFirstAt: status.firstAt,
    timezone: "UTC",
    coverage: { sources: status.sources },
    historyCoverage: {
      ...range,
      gapDays: [],
      knownDays: empty ? [] : fixtureDays(range),
    },
    daily: empty ? [] : groups(fixtureRows(range), "provider"),
    previousDaily: empty ? [] : groups(fixtureRows(previous), "provider"),
    heatmap: heatmap(range, scenario),
    incidents: {
      from: new Date(to - 3_600_000).toISOString(),
      to: range.to,
      status: empty ? "unavailable" : "available",
      requests: empty ? 0 : 86,
      failed: empty ? 0 : 9,
      failures: empty
        ? []
        : [
            { status: 429, count: 6 },
            { status: 502, count: 3 },
          ],
    },
    partial: false,
  };
};

export const seriesFixture = (
  range: UsageRange,
  scenario: Scenario = "recorded"
): UsageSeries => ({
  timezone: "UTC",
  status: "available",
  groups: scenario === "empty" ? [] : groups(fixtureRows(range), "model"),
});

export const accountsFixture = function accountsFixture(
  range: UsageRange & { cursor?: string },
  scenario: Scenario = "recorded"
): UsageAccountPage {
  const page = Number(range.cursor ?? "0");
  const all = [
    ...Map.groupBy(
      scenario === "empty" ? [] : fixtureRows(range),
      (row) => row.account
    ),
  ];
  const size = 4;
  return {
    timezone: "UTC",
    asOf: range.to,
    next: (page + 1) * size < all.length ? String(page + 1) : null,
    groups: all.slice(page * size, (page + 1) * size).map(([id, rows]) => {
      const account = fixtureAccounts.find((entry) => entry.index === id);
      return {
        key: { provider: account?.kind ?? null, account: id },
        buckets: dailyBuckets(rows),
      };
    }),
  };
};

export const forecastFixture = function forecastFixture(
  range: UsageRange,
  scenario: Scenario = "recorded"
): UsageForecastResult {
  const rows =
    scenario === "empty" ? [] : fixtureRows({ from: firstAt, to: range.to });
  const series = [null, ...labs].map((provider) => {
    const buckets = dailyBuckets(
      provider === null ? rows : rows.filter((row) => row.provider === provider)
    );
    const forecast = (value: (bucket: (typeof buckets)[number]) => number) =>
      usageForecast({
        timeZone: "UTC",
        days: buckets.map((bucket) => ({
          day: usageDay(Date.parse(bucket.at), "UTC"),
          requests: bucket.requests,
          value: value(bucket),
        })),
        calculatedAt: range.to,
      });
    return {
      provider,
      requests: forecast((bucket) => bucket.requests),
      tokens: forecast((bucket) => Number(bucket.details?.tokens.total.sum)),
      apiEstimate: forecast((bucket) =>
        Number(bucket.details?.apiEstimate.amount)
      ),
      excluded: { tokens: 0, apiEstimate: 0 },
    };
  });
  const forecasts: UsageForecastResult["forecasts"] = {
    calculatedAt: range.to,
    timezone: "UTC",
    basis: "recorded-usage",
    warnings: [],
    series,
  };
  const estimate = scenario === "recorded";
  const to = Date.parse(range.to);
  const windows = labs
    .slice(0, 2)
    .map((provider) => ({ provider, windowSeconds: 604_800 }));
  return {
    forecasts,
    capacity: {
      to,
      windows,
      forecasts: windows.map((window) => ({
        ...window,
        status: estimate ? "estimated" : "learning",
        history: { completedWeeks: estimate ? 22 : 0 },
        points: estimate ? [{ at: to + 7 * 86_400_000 }] : [],
        runsOutAt:
          estimate && window.provider === "claude" ? to + 2 * 86_400_000 : null,
        reasons: [],
      })),
    },
  };
};
