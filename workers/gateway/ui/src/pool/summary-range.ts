import * as Schema from "effect/Schema";

import {
  addUsageDays,
  usageDay,
  usageDayStart,
} from "../../../src/usage/calendar.ts";
import type { RangeDays } from "./summary-model.ts";

const isString = Schema.is(Schema.String);

/** Calendar conversions shared with the worker. Dates use the zone the worker reports. */
export const zonedDay = (at: string | number, timeZone = "UTC") =>
  usageDay(isString(at) ? Date.parse(at) : at, timeZone);

export const zonedMidnight = (day: string, timeZone = "UTC") =>
  usageDayStart(day, timeZone);

/** The longest span the summary and capacity reads accept, in elapsed days. */
export const maxRangeDays = 400;
const dayMs = 86_400_000;

/** A fixed window, or everything since the pool's first retained request, bounded to 400 days. */
export type RangeChoice =
  | { readonly kind: "days"; readonly days: RangeDays }
  | { readonly kind: "since"; readonly first: string };

/** The approved mock opens on 90 days, where the forecast and a usual week both show. */
export const defaultRange: RangeChoice = { kind: "days", days: 90 };

/** Where a range ends: now, or where a history that is no longer fetched does. */
export const untilWhen = (now: number, endedAt: string | undefined) =>
  endedAt === undefined ? now : Math.min(now, Date.parse(endedAt));

export const rangeKey = (choice: RangeChoice) =>
  choice.kind === "days" ? String(choice.days) : `since ${choice.first}`;

export interface SummaryBounds {
  readonly from: string;
  readonly timeZone: string;
  readonly to: string;
  /** Whole days the capacity read covers for the same end. */
  readonly days: number;
  /** The since-start window hit the 400-day limit, so older retained requests are outside it. */
  readonly bounded: boolean;
}

/**
 * Whole configured zone days ending with today, so each daily bucket is a full calendar day but today. A
 * since-start window begins at the configured zone midnight before the first retained request, never earlier
 * than the first whole day inside the 400-day limit.
 */
export const summaryRange = function summaryRange(
  choice: RangeChoice,
  now: number,
  timeZone = "UTC"
): SummaryBounds {
  if (choice.kind === "days") {
    const today = zonedDay(now, timeZone);
    const first = zonedMidnight(addUsageDays(today, 1 - choice.days), timeZone);
    return {
      from: new Date(first).toISOString(),
      timeZone,
      to: new Date(now).toISOString(),
      days: choice.days,
      bounded: false,
    };
  }
  const limit = now - maxRangeDays * dayMs;
  let start = zonedMidnight(zonedDay(choice.first, timeZone), timeZone);
  const bounded = start < limit;
  if (bounded) {
    start = zonedMidnight(zonedDay(limit, timeZone), timeZone);
    if (start < limit) {
      start = zonedMidnight(
        addUsageDays(zonedDay(start, timeZone), 1),
        timeZone
      );
    }
  }
  return {
    from: new Date(start).toISOString(),
    timeZone,
    to: new Date(now).toISOString(),
    days: Math.min(maxRangeDays, Math.max(1, Math.ceil((now - start) / dayMs))),
    bounded,
  };
};

/**
 * What the member route is asked for: its own fixed windows only. A since-start choice falls back to
 * the last 7 days, sent with their own bounds, never the dynamic range.
 */
export const personalRange = function personalRange(
  choice: RangeChoice,
  bounds: SummaryBounds,
  now: number
) {
  if (choice.kind === "days") {
    return { from: bounds.from, to: bounds.to, days: choice.days };
  }
  const week = summaryRange({ kind: "days", days: 7 }, now, bounds.timeZone);
  return { from: week.from, to: week.to, days: 7 as const };
};

/** The since-start option, only when the pool's first retained request is known. */
export const sinceOption = function sinceOption(
  retainedFirstAt: string | null | undefined,
  now: number,
  timeZone = "UTC"
) {
  if (retainedFirstAt === null || retainedFirstAt === undefined) {
    return null;
  }
  const first = Date.parse(retainedFirstAt);
  if (!Number.isFinite(first) || first > now) {
    return null;
  }
  const choice: RangeChoice = { kind: "since", first: retainedFirstAt };
  return { choice, bounds: summaryRange(choice, now, timeZone) };
};
