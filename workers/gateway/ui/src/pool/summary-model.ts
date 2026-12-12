import type {
  UsageSummaryBucket,
  UsageSummaryGroup,
} from "../../../src/history-contract.ts";
import { addUsageDays } from "../../../src/usage/calendar.ts";
import { maxRangeDays, zonedDay } from "./summary-range.ts";

// Pure readings of one summary answer. Nothing here decides health, plans or routing; a value the
// summary does not carry stays null so the page says "unknown" instead of drawing a zero.

export type Metric = "cost" | "tokens" | "requests";
export type Breakdown = "provider" | "model";
export type RangeDays = 7 | 30 | 90;

export interface Total {
  /** Sum of the known values; null when no bucket carried the metric. */
  readonly value: number | null;
  /** Requests whose bucket lacked the metric, such as counts-only or unpriced usage. */
  readonly missing: number;
}

export const bucketValue = function bucketValue(
  bucket: UsageSummaryBucket,
  metric: Metric
): number | null {
  if (metric === "requests") {
    return bucket.requests;
  }
  if (bucket.details === null) {
    return null;
  }
  if (metric === "tokens") {
    const { sum } = bucket.details.tokens.total;
    return sum === null ? null : Number(sum);
  }
  const money = bucket.details.apiEstimate;
  return money.status === "available" && money.amount !== null
    ? Number(money.amount)
    : null;
};

export const groupTotal = function groupTotal(
  group: UsageSummaryGroup,
  metric: Metric
): Total {
  let value: number | null = null;
  let missing = 0;
  for (const bucket of group.buckets) {
    const known = bucketValue(bucket, metric);
    if (known !== null) {
      value = (value ?? 0) + known;
    }
    // A known sum can still leave some requests without the metric: unpriced requests, or rows
    // whose source reported no token counts. Counts-only buckets lack it for every request.
    if (metric === "requests") {
      continue;
    }
    if (bucket.details === null || (metric === "tokens" && known === null)) {
      missing += bucket.requests;
    } else if (metric === "cost") {
      missing += bucket.requests - bucket.details.apiEstimate.pricedRequests;
    } else {
      missing += bucket.details.tokens.total.missing;
    }
  }
  return { value, missing };
};

export const total = function total(
  groups: readonly UsageSummaryGroup[],
  metric: Metric
): Total {
  let value: number | null = null;
  let missing = 0;
  for (const group of groups) {
    const next = groupTotal(group, metric);
    if (next.value !== null) {
      value = (value ?? 0) + next.value;
    }
    missing += next.missing;
  }
  return { value, missing };
};

/** Priced and unpriced request counts behind the current API estimate. */
export const pricing = function pricing(groups: readonly UsageSummaryGroup[]) {
  let priced = 0;
  let unpriced = 0;
  let countsOnly = 0;
  for (const group of groups) {
    for (const bucket of group.buckets) {
      if (bucket.details === null) {
        countsOnly += bucket.requests;
      } else {
        priced += bucket.details.apiEstimate.pricedRequests;
        unpriced += bucket.details.apiEstimate.excluded.unpriced;
      }
    }
  }
  return { priced, unpriced, countsOnly };
};

/**
 * Cache reads as a share of tokens, over buckets whose cache and total counts are both known.
 * `partial` says some buckets were left out, so the share describes only the counted ones.
 */
export const cacheShare = function cacheShare(
  groups: readonly UsageSummaryGroup[]
) {
  let cache = 0;
  let all = 0;
  let partial = false;
  for (const group of groups) {
    for (const bucket of group.buckets) {
      const tokens = bucket.details?.tokens;
      if (
        tokens === undefined ||
        tokens.total.sum === null ||
        tokens.cacheRead.sum === null ||
        tokens.total.missing > 0 ||
        tokens.cacheRead.missing > 0
      ) {
        if (bucket.requests > 0) {
          partial = true;
        }
        continue;
      }
      cache += Number(tokens.cacheRead.sum);
      all += Number(tokens.total.sum);
    }
  }
  // Fresh tokens are the same counted buckets' tokens not read from cache.
  return { share: all > 0 ? cache / all : null, fresh: all - cache, partial };
};

const weekdays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/**
 * The weekday with the highest average over the days that have a value, or null without any.
 * A tie goes to the earlier day of the week, Monday first.
 */
export const busiestWeekday = function busiestWeekday(
  days: readonly Day[]
): string | null {
  const sums = new Map<number, { total: number; days: number }>();
  for (const day of days) {
    const value = dayTotal(day);
    if (value === null) {
      continue;
    }
    const weekday = new Date(`${day.day}T12:00:00Z`).getUTCDay();
    const entry = sums.get(weekday) ?? { total: 0, days: 0 };
    sums.set(weekday, { total: entry.total + value, days: entry.days + 1 });
  }
  let best: { weekday: number; average: number } | null = null;
  for (const weekday of [1, 2, 3, 4, 5, 6, 0]) {
    const entry = sums.get(weekday);
    if (!entry) {
      continue;
    }
    const average = entry.total / entry.days;
    if (best === null || average > best.average) {
      best = { weekday, average };
    }
  }
  return best === null || best.average <= 0
    ? null
    : (weekdays[best.weekday] ?? null);
};

/** Runs of consecutive known values; an unknown day breaks the line instead of reading as zero. */
export const knownRuns = function knownRuns(
  values: readonly (number | null)[]
) {
  const runs: { readonly index: number; readonly value: number }[][] = [];
  let run: { index: number; value: number }[] = [];
  for (const [index, value] of values.entries()) {
    if (value === null) {
      if (run.length > 0) {
        runs.push(run);
      }
      run = [];
    } else {
      run.push({ index, value });
    }
  }
  if (run.length > 0) {
    runs.push(run);
  }
  return runs;
};

/** Change against the previous equal range; null when either side is unknown or the base is zero. */
export const delta = (current: number | null, previous: number | null) =>
  current === null || previous === null || previous === 0
    ? null
    : (current - previous) / previous;

export const groupKey = (group: UsageSummaryGroup, by: Breakdown) =>
  (by === "model" ? group.model : group.provider) ?? null;

export interface Day {
  readonly day: string;
  readonly partial: boolean;
  /** Per group key, in `keys` order; null when that group's day lacks the metric. */
  readonly values: readonly (number | null)[];
}

export interface Stack {
  readonly keys: readonly (string | null)[];
  readonly days: readonly Day[];
}

/** Every calendar day the answered bounds touch, today included, at most 401. */
export const calendarDays = function calendarDays(
  from: string,
  to: string,
  timeZone = "UTC"
): string[] {
  const end = Date.parse(to);
  if (!Number.isFinite(Date.parse(from)) || !Number.isFinite(end)) {
    return [];
  }
  const last = zonedDay(end - 1, timeZone);
  const days: string[] = [];
  for (
    let day = zonedDay(from, timeZone);
    day <= last && days.length <= maxRangeDays;
  ) {
    days.push(day);
    day = addUsageDays(day, 1);
  }
  return days;
};

/** The answered window: its bounds and the days whose capture the producer proved complete. */
export interface Calendar {
  readonly from: string;
  readonly to: string;
  readonly knownDays: readonly string[];
  readonly timezone?: string;
}

/**
 * One column per calendar day of the answered range, one stacked part per group. A day the summary
 * returned no bucket for is unknown, unless the producer proved that day's capture complete, which
 * makes its absence a true zero.
 */
export const stack = function stack(
  groups: readonly UsageSummaryGroup[],
  by: Breakdown,
  metric: Metric,
  calendar?: Calendar
): Stack {
  const keys = [...new Set(groups.map((group) => groupKey(group, by)))];
  const days = new Map<
    string,
    { partial: boolean; values: (number | null)[] }
  >();
  for (const group of groups) {
    const index = keys.indexOf(groupKey(group, by));
    for (const bucket of group.buckets) {
      const day = zonedDay(bucket.at, calendar?.timezone);
      const entry = days.get(day) ?? {
        partial: false,
        values: keys.map((): number | null => null),
      };
      const value = bucketValue(bucket, metric);
      entry.partial ||= bucket.partial;
      if (value !== null) {
        entry.values[index] = (entry.values[index] ?? 0) + value;
      }
      days.set(day, entry);
    }
  }
  if (calendar !== undefined) {
    const known = new Set(calendar.knownDays);
    for (const day of calendarDays(
      calendar.from,
      calendar.to,
      calendar.timezone
    )) {
      if (!days.has(day)) {
        days.set(day, {
          partial: false,
          values: keys.map(() => (known.has(day) ? 0 : null)),
        });
      }
    }
  }
  return {
    keys,
    days: [...days.entries()]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([day, entry]) => ({ day, ...entry })),
  };
};

export const dayTotal = (day: Day) =>
  day.values.some((value) => value !== null)
    ? day.values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
    : null;
