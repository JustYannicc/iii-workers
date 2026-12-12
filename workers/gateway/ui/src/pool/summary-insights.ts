import type {
  UsageForecast,
  UsageForecasts,
  UsageSummaryGroup,
} from "../../../src/history-contract.ts";
import type {
  OverviewUsageSlice,
  PoolUsageSummaryResult,
} from "./pool-types.ts";
import type { Breakdown, Metric, Total } from "./summary-model.ts";
import { delta, groupKey, total } from "./summary-model.ts";

export const comparisonDelta = (
  summary: Pick<
    PoolUsageSummaryResult,
    "comparison" | "comparisonComplete" | "daily" | "previousDaily"
  >,
  metric: Metric
) => {
  if (summary.comparisonComplete !== true) {
    return null;
  }
  const compared = summary.comparison;
  const current = total(compared?.currentDaily ?? summary.daily, metric).value;
  const previous = total(summary.previousDaily, metric).value;
  return previous === null || compared === undefined
    ? delta(current, previous)
    : delta(current, previous * (compared.currentMs / compared.previousMs));
};

export interface BreakdownRow {
  readonly key: string | null;
  readonly total: Total;
  readonly requests: number;
  readonly share: number | null;
  /** Current official API cost from the summary's usage slices, by the same key. */
  readonly cost: { readonly amount: number | null; readonly unpriced: number };
}

export const breakdown = function breakdown(
  groups: readonly UsageSummaryGroup[],
  slices: readonly OverviewUsageSlice[],
  by: Breakdown,
  metric: Metric
): BreakdownRow[] {
  const keys = [...new Set(groups.map((group) => groupKey(group, by)))];
  const all = total(groups, metric).value;
  return keys
    .map((key) => {
      const own = groups.filter((group) => groupKey(group, by) === key);
      const sum = total(own, metric);
      const mine = slices.filter(
        (slice) => (by === "model" ? slice.model : slice.provider) === key
      );
      const priced = mine.filter((slice) => slice.apiBilled !== null);
      return {
        key,
        total: sum,
        requests: total(own, "requests").value ?? 0,
        share:
          sum.value === null || all === null || all === 0
            ? null
            : sum.value / all,
        cost: {
          amount:
            priced.length === 0
              ? null
              : priced.reduce(
                  (amount, slice) => amount + Number(slice.apiBilled),
                  0
                ),
          unpriced: mine.reduce((count, slice) => count + slice.apiUnpriced, 0),
        },
      };
    })
    .toSorted(
      (a, b) =>
        (b.total.value ?? -1) - (a.total.value ?? -1) || b.requests - a.requests
    );
};

const forecastMetric = {
  cost: "apiEstimate",
  tokens: "tokens",
  requests: "requests",
} as const;

/** The producer's forecast for one lab, or the pool when `provider` is null. */
export const forecastFor = function forecastFor(
  forecasts: UsageForecasts,
  provider: string | null,
  metric: Metric
): UsageForecast | undefined {
  return forecasts.series.find((series) => series.provider === provider)?.[
    forecastMetric[metric]
  ];
};

/** Hours of the heatmap as the producer averaged them: tokens per sampled hour, per lab or all. */
export const heat = function heat(
  summary: PoolUsageSummaryResult["heatmap"],
  provider: string | null = null
) {
  const cells = new Map<
    string,
    { tokens: number; hours: number; unknown: boolean }
  >();
  for (const cell of summary.cells) {
    if (provider !== null && cell.provider !== provider) {
      continue;
    }
    const key = `${cell.weekday}:${cell.hour}`;
    const entry = cells.get(key) ?? { tokens: 0, hours: 0, unknown: false };
    if (cell.tokens.sum === null) {
      entry.unknown = true;
    } else {
      entry.tokens += Number(cell.tokens.sum);
    }
    entry.hours = Math.max(entry.hours, cell.sampleHours);
    cells.set(key, entry);
  }
  return (weekday: number, hour: number) => {
    const entry = cells.get(`${weekday}:${hour}`);
    if (entry === undefined || entry.hours === 0) {
      return null;
    }
    return entry.unknown && entry.tokens === 0
      ? null
      : entry.tokens / entry.hours;
  };
};

/** Each sampled hour of the heatmap for a readable list: a value, or null when tokens went unrecorded. */
export const heatHours = function heatHours(
  summary: PoolUsageSummaryResult["heatmap"]
) {
  const hours = new Map<
    string,
    {
      weekday: number;
      hour: number;
      tokens: number;
      unknown: boolean;
      samples: number;
    }
  >();
  for (const cell of summary.cells) {
    if (cell.sampleHours === 0) {
      continue;
    }
    const key = `${cell.weekday}:${cell.hour}`;
    const entry = hours.get(key) ?? {
      weekday: cell.weekday,
      hour: cell.hour,
      tokens: 0,
      unknown: false,
      samples: 0,
    };
    if (cell.tokens.sum === null) {
      entry.unknown = true;
    } else {
      entry.tokens += Number(cell.tokens.sum);
    }
    entry.samples = Math.max(entry.samples, cell.sampleHours);
    hours.set(key, entry);
  }
  return [...hours.values()]
    .toSorted((a, b) => a.weekday - b.weekday || a.hour - b.hour)
    .map((entry) => ({
      weekday: entry.weekday,
      hour: entry.hour,
      value:
        entry.unknown && entry.tokens === 0
          ? null
          : entry.tokens / entry.samples,
    }));
};

/**
 * Failures worth an alert now: real failures in the last hour. A 499 is a client that hung up,
 * never the pool failing, so it is dropped even if a producer reports it.
 */
/** An incident read older than this no longer describes "right now"; the line hides until a new one. */
export const incidentFreshMs = 5 * 60_000;

export const incident = function incident(
  incidents: PoolUsageSummaryResult["incidents"],
  now?: number
) {
  if (incidents.status === "unavailable") {
    return { state: "unknown" as const };
  }
  // Failures only reach the page through a re-read; without one the hour moves on.
  if (now !== undefined && now - Date.parse(incidents.to) > incidentFreshMs) {
    return { state: "unknown" as const };
  }
  const failures = incidents.failures
    .filter((failure) => failure.status !== 499)
    .toSorted((a, b) => b.count - a.count);
  const hungUp = incidents.failures
    .filter((failure) => failure.status === 499)
    .reduce((count, failure) => count + failure.count, 0);
  const failed = Math.max(0, incidents.failed - hungUp);
  const partial = incidents.status === "partial";
  if (failed === 0) {
    return { state: "clear" as const, partial };
  }
  return {
    state: "failing" as const,
    partial,
    failed,
    requests: incidents.requests,
    failures,
  };
};
