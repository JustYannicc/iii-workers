import type { DatabaseSync } from "node:sqlite";

import type { Mutable } from "effect/Types";

import type { HistoryStatus, UsageOverview } from "../history-contract.ts";
import { addUsageDays, shiftUsageDays, usageDayStart } from "./calendar.ts";
import { heatmap } from "./history-heatmap.ts";
import {
  covers,
  iso,
  rangeDays,
  readDaily,
  readFailures,
} from "./history-queries.ts";
import type { Interval } from "./history-queries.ts";
import { HOUR_MS } from "./manager-history.ts";
import type { Prices } from "./prices.ts";
import { summaryGroups } from "./summary-buckets.ts";

export const overview = (
  db: DatabaseSync | null,
  source: string,
  range: Interval,
  coverage: readonly Interval[],
  status: HistoryStatus,
  prices: Prices | undefined,
  watermark: number | null
): UsageOverview => {
  const timeZone = status.timezone;
  const days = [...rangeDays(range, timeZone)];
  const current = {
    from: range.from,
    to: Math.max(range.from, Math.min(range.to, watermark ?? range.from)),
  };
  const previousFrom = shiftUsageDays(range.from, -days.length, timeZone);
  const shiftedEnd = shiftUsageDays(current.to, -days.length, timeZone);
  // The two occurrences of a repeated local time can shift to the same instant.
  const previousEnd =
    shiftedEnd <= previousFrom
      ? previousFrom + (current.to - current.from)
      : shiftedEnd;
  const previous = {
    from: previousFrom,
    to: Math.max(
      previousFrom,
      Math.min(watermark ?? previousFrom, previousEnd)
    ),
  };
  const comparisonComplete =
    current.to > current.from &&
    previous.to > previous.from &&
    covers(coverage, current.from, current.to) &&
    covers(coverage, previous.from, previous.to);
  const dailyGroups = (period: Interval) =>
    db === null || period.to <= period.from
      ? []
      : summaryGroups(
          readDaily(db, source, period, timeZone),
          period,
          coverage,
          prices,
          timeZone,
          "lab"
        );
  const knownDays = days.filter((day) =>
    covers(
      coverage,
      Math.max(range.from, usageDayStart(day, timeZone)),
      Math.min(range.to, usageDayStart(addUsageDays(day, 1), timeZone))
    )
  );
  const known = new Set(knownDays);
  const gapDays = days.filter((day) => !known.has(day));
  const latestCovered = Math.max(0, ...coverage.map(({ to }) => to));
  const recent = { from: Math.max(1, range.to - HOUR_MS), to: range.to };
  let recentStatus: UsageOverview["incidents"]["status"] = "unavailable";
  if (covers(coverage, recent.from, recent.to)) {
    recentStatus = "available";
  } else if (
    coverage.some((span) => span.from < recent.to && recent.from < span.to)
  ) {
    recentStatus = "partial";
  }
  const durations = {
    currentMs: current.to - current.from,
    previousMs: previous.to - previous.from,
  };
  const compare = () =>
    current.to === range.to
      ? durations
      : { ...durations, currentDaily: dailyGroups(current) };
  const comparison = comparisonComplete ? compare() : undefined;
  const result: Mutable<UsageOverview> = {
    from: iso(range.from),
    to: iso(range.to),
    timezone: timeZone,
    comparisonComplete,

    previous: { from: iso(previous.from), to: iso(previous.to) },
    readFrom: iso(previous.from),
    asOf: latestCovered === 0 ? null : iso(Math.min(range.to, latestCovered)),
    retainedFirstAt: status.firstAt,
    coverage: { sources: status.sources },
    historyCoverage: {
      from: iso(range.from),
      to: iso(range.to),
      knownDays,
      gapDays,
    },
    daily: dailyGroups(range),
    previousDaily: dailyGroups(previous),
    heatmap:
      db === null
        ? {
            from: iso(range.from),
            to: iso(range.to),
            basis: "recorded-usage",
            status: "unavailable",
            cells: [],
          }
        : heatmap(db, source, range, coverage, timeZone),
    incidents: {
      from: iso(recent.from),
      to: iso(recent.to),
      status: recentStatus,
      ...(db === null
        ? { requests: 0, failed: 0, failures: [] }
        : readFailures(db, source, recent)),
    },
    partial: gapDays.length > 0,
  };
  if (comparison !== undefined) {
    result.comparison = comparison;
  }
  return result;
};
