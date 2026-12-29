import { DateTime, Option } from "effect";
import { RESET_LEAD_MS, resetLead } from "pool-routing/claude-windows";

import { boundaryUsage } from "./boundary-usage.ts";
import type { BoundaryUsage } from "./boundary-usage.ts";
import { cycleStart, dateStart } from "./calendar.ts";
import {
  asStored,
  compactFresh,
  compactWindows,
  providersOf,
  includesProvider,
} from "./capture-format.ts";
import { trackFirstReset } from "./claude-first-reset.ts";
import { countsEachLimit } from "./codex-limits.ts";
import { deltaHistory } from "./delta-history.ts";
import type { WindowDelta } from "./delta-history.ts";
import { recordPeak, withWeeklyRate, weightedTotal } from "./projection.ts";
import type {
  WeightedTotal,
  ProjectionPeak,
  ProjectionProvider,
  ProjectionWeek,
} from "./projection.ts";
import {
  answerThrough,
  consistentOwnership,
  consistentScopes,
  DEFAULT_MAX_SAMPLE_GAP_MS,
  observedInTime,
  planBalance,
  weeklyOnly,
} from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import {
  comparableWindows,
  fixedLimits,
  splitWindows,
} from "./window-capacity.ts";
import type { FixedLimits } from "./window-capacity.ts";

const MINUTE_MS = 60_000;
const QUARTER_MS = 15 * MINUTE_MS;
const WEEK_PERIOD_MIN = 6 * 24 * 60 * MINUTE_MS;
const WEEK_PERIOD_MAX = 8 * 24 * 60 * MINUTE_MS;
const DEFAULT_PRICE_MAX_AGE_MS = 36 * 60 * MINUTE_MS;

export interface EnrollmentInterval {
  readonly team: string;
  readonly from: number;
  /** A null end means the interval remains in force. */
  readonly to: number | null;
  readonly enrolled: number;
}

export interface EnrollmentTimeline {
  /** Earliest instant for which the roster is complete. */
  readonly since: number;
  readonly intervals: readonly EnrollmentInterval[];
}

/** Sealed operational totals from ledger/queries. A provider-empty row seals an idle bucket. */
export interface OperationalBucket {
  readonly bucket: number;
  readonly provider: string;
  readonly requests: number;
  readonly failures: number;
  readonly blocked: number;
  readonly throttles: number;
}

export interface ProviderTerms {
  readonly provider: string;
  readonly monthlyUsdPerAccount: number | null;
  readonly fixedMonthlyUsd: number | null;
  readonly priceAsOf: number | null;
  readonly weeklyCapacityPerAccount?: number | null;
  readonly sharedCapacity?: boolean;
  /** Quota units used for both weekly burn and weekly capacity. */
  readonly unit?: string;
}

export interface AggregateHistoryOptions {
  /** Leave the demand of these unknown until their counter replay runs. */
  readonly deferred?: ReadonlySet<string>;
  readonly now: number;
  readonly readings: readonly Reading[];
  readonly enrollment: EnrollmentTimeline;
  readonly operations: readonly OperationalBucket[];
  /** Quarters without a record that the plan of a provider may do without. */
  readonly vouched?: ReadonlyMap<string, ReadonlySet<number>>;
  readonly providers: readonly ProviderTerms[];
  readonly timezone?: string;
  /** JavaScript weekday numbering, with Sunday as zero. Defaults to Monday. */
  readonly weekStartsOn?: number;
  /** Number of completed week boundaries to include, oldest first. Defaults to six. */
  readonly periodCount?: number;
  /** Gauge estimates use only consecutive complete weeks after the latest gap. */
  readonly sinceLastGap?: boolean;
  /** Exclude opening usage and evaluate the last closed sample at the cutoff. */
  readonly coincident?: boolean;
  readonly maxSampleGapMs?: number;
  readonly priceMaxAgeMs?: number;
  readonly otherMonthlyUsd?: number | null;
}

export interface EpochRange {
  readonly from: number;
  readonly to: number;
}

export interface ProviderPeriod extends ProjectionWeek, EpochRange {
  readonly paid: number;
  readonly healthy: number;
  readonly resetsAmbiguous: boolean;
  readonly unknownLimit: boolean;
  readonly blockedWorkUnquantified: boolean;
  readonly readings: readonly Reading[];
  readonly operations: readonly OperationalBucket[];
}

export interface HistoricalPeriod extends EpochRange {
  readonly complete: boolean;
  readonly enrolled: number | null;
  readonly personDays: number | null;
  readonly personWeeks: number | null;
  readonly providers: Readonly<Record<string, ProviderPeriod>>;
}

export interface HistoryAggregate {
  readonly asOf: number;
  readonly timezone: string;
  readonly weekStartsOn: number;
  readonly currentEnrolled: number | null;
  readonly currentWeek: EpochRange;
  readonly periods: readonly HistoricalPeriod[];
  readonly providers: readonly ProjectionProvider[];
  readonly otherMonthlyUsd: number | null;
}

interface LocalParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

interface FormatterParts extends LocalParts {
  readonly weekday: number;
  readonly offset: string;
}

interface WindowSample {
  readonly key: string;
  readonly provider: string;
  readonly account: string;
  readonly bucket: string;
  readonly unit: string;
  readonly kind: "quota" | "rate" | "spend";
  readonly shared: boolean;
  readonly remaining: number;
  readonly limit: number | null;
  readonly periodMs: number | null;
  readonly resetAt: number | null;
  readonly observedAt: number;
  readonly cadence: WindowReading["cadence"];
  readonly timeZone: string | undefined;
  readonly models: readonly string[];
}

interface ProviderWindowFacts {
  readonly unit: string | null;
  readonly weeklyKeys: ReadonlySet<string>;
  readonly sharedWeekly: boolean;
  readonly weeklyCapacity: number | null;
  readonly inferred?: boolean | undefined;
  readonly unknownLimit: boolean;
  readonly ambiguous: boolean;
}

interface WeeklyMetrics {
  readonly burn: number;
  readonly peaks: readonly ProjectionPeak[];
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

const formatterFor = (timezone: string, withOffset = false) => {
  const key = `${timezone}\u0000${withOffset}`;
  const cached = formatterCache.get(key);
  if (cached) {
    return cached;
  }
  const options: Intl.DateTimeFormatOptions = {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  };
  if (withOffset) {
    options.timeZoneName = "longOffset";
  }
  const formatter = new Intl.DateTimeFormat("en-CA", options);
  formatterCache.set(key, formatter);
  return formatter;
};

const weekdayFormatterCache = new Map<string, Intl.DateTimeFormat>();
const weekdayFor = (timezone: string) => {
  const cached = weekdayFormatterCache.get(timezone);
  if (cached) {
    return cached;
  }
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
  });
  weekdayFormatterCache.set(timezone, formatter);
  return formatter;
};

const partMap = (parts: readonly Intl.DateTimeFormatPart[]) =>
  Object.fromEntries(parts.map((part) => [part.type, part.value]));

const zonedParts = (epochMs: number, timezone: string): FormatterParts => {
  const parts = partMap(formatterFor(timezone, true).formatToParts(epochMs));
  const { weekday } = partMap(weekdayFor(timezone).formatToParts(epochMs));
  const weekdayNumber = new Map([
    ["Sun", 0],
    ["Mon", 1],
    ["Tue", 2],
    ["Wed", 3],
    ["Thu", 4],
    ["Fri", 5],
    ["Sat", 6],
  ]);
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: weekdayNumber.get(weekday ?? "") ?? 0,
    offset: (parts.timeZoneName ?? "GMT").replace("GMT", "") || "+00:00",
  };
};

const localDate = (epochMs: number, timezone: string): LocalParts => {
  const parts = partMap(formatterFor(timezone).formatToParts(epochMs));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
};

/** The first instant of this civil date, even when midnight is skipped. */
export const localMidnight = (
  year: number,
  month: number,
  day: number,
  timezone: string
): number => {
  // Keep the same Intl zone names as the enrollment formatters.
  const zone = DateTime.zoneMakeNamed(timezone);
  const start = Option.isSome(zone)
    ? dateStart(year, month, day, zone.value)
    : null;
  if (start === null) {
    throw new RangeError(`Local date does not resolve in ${timezone}`);
  }
  return start;
};

const shiftDate = (parts: LocalParts, dayDelta: number): LocalParts => {
  const date = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day + dayDelta)
  );
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: 0,
    minute: 0,
    second: 0,
  };
};

/** The start of the week containing an instant in a supplied timezone. */
export const weekStart = (
  epochMs: number,
  timezone = "UTC",
  weekStartsOn = 1
): number => {
  if (!Number.isInteger(weekStartsOn) || weekStartsOn < 0 || weekStartsOn > 6) {
    throw new RangeError(
      "weekStartsOn must be a JavaScript weekday from 0 through 6"
    );
  }
  const parts = localDate(epochMs, timezone);
  const localDateAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day);
  const weekday = new Date(localDateAsUtc).getUTCDay();
  const delta = (weekday - weekStartsOn + 7) % 7;
  const start = shiftDate(parts, -delta);
  return localMidnight(start.year, start.month, start.day, timezone);
};

/** Add whole local days without assuming every day has 24 hours. */
export const addLocalDays = (
  epochMs: number,
  days: number,
  timezone = "UTC"
): number => {
  const parts = localDate(epochMs, timezone);
  const shifted = shiftDate(parts, days);
  return localMidnight(shifted.year, shifted.month, shifted.day, timezone);
};

interface WeekRanges {
  readonly current: EpochRange;
  readonly completed: readonly EpochRange[];
}

const weekRanges = (
  now: number,
  count: number,
  timezone: string,
  weekStartsOn: number
): WeekRanges => {
  const currentStart = weekStart(now, timezone, weekStartsOn);
  const currentEnd = addLocalDays(currentStart, 7, timezone);
  const completed: EpochRange[] = [];
  for (let index = count; index >= 1; index -= 1) {
    const from = addLocalDays(currentStart, -7 * index, timezone);
    const to = addLocalDays(from, 7, timezone);
    completed.push({ from, to });
  }
  return { current: { from: currentStart, to: currentEnd }, completed };
};

/** The last full weeks before now, oldest first. */
export const completedWeeks = (
  now: number,
  count: number,
  timezone: string,
  weekStartsOn: number
) => weekRanges(now, count, timezone, weekStartsOn).completed;

const finiteInteger = (value: number): boolean => Number.isSafeInteger(value);

const intervalsForTeam = (
  intervals: readonly EnrollmentInterval[],
  team: string
): readonly EnrollmentInterval[] =>
  intervals
    .filter((interval) => interval.team === team)
    .toSorted((left, right) => left.from - right.from);

const teamIntervalsCover = (
  intervals: readonly EnrollmentInterval[],
  from: number,
  to: number
): boolean => {
  const teams = new Set(intervals.map((interval) => interval.team));
  if (teams.size === 0) {
    return false;
  }
  for (const team of teams) {
    let cursor = from;
    for (const interval of intervalsForTeam(intervals, team)) {
      const intervalEnd = interval.to ?? Number.POSITIVE_INFINITY;
      if (intervalEnd <= cursor || interval.from >= to) {
        continue;
      }
      if (interval.from > cursor) {
        return false;
      }
      cursor = Math.max(cursor, intervalEnd);
      if (cursor >= to) {
        break;
      }
    }
    if (cursor < to) {
      return false;
    }
  }
  return true;
};

interface EnrollmentExposure {
  readonly covered: boolean;
  readonly personDays: number | null;
  readonly enrolled: number | null;
}

const enrollmentIsValid = (
  timeline: EnrollmentTimeline,
  from: number,
  to: number
): boolean => {
  const { intervals } = timeline;
  const validRows = intervals.every(
    (interval) =>
      interval.team.trim().length > 0 &&
      finiteInteger(interval.from) &&
      (interval.to === null || finiteInteger(interval.to)) &&
      Number.isSafeInteger(interval.enrolled) &&
      interval.enrolled >= 0 &&
      (interval.to === null || interval.from < interval.to)
  );
  if (!validRows || !finiteInteger(timeline.since) || timeline.since > from) {
    return false;
  }
  const teams = new Set(intervals.map((interval) => interval.team));
  for (const team of teams) {
    const teamIntervals = intervalsForTeam(intervals, team);
    let priorEnd = Number.NEGATIVE_INFINITY;
    for (const interval of teamIntervals) {
      if (interval.from < priorEnd) {
        return false;
      }
      priorEnd = interval.to ?? Number.POSITIVE_INFINITY;
    }
  }
  return teamIntervalsCover(intervals, from, to);
};

const enrollmentBoundaries = (
  intervals: readonly EnrollmentInterval[],
  from: number,
  to: number,
  timezone: string
): readonly number[] => {
  const boundaries = new Set<number>([from, to]);
  for (const interval of intervals) {
    if (interval.from > from && interval.from < to) {
      boundaries.add(interval.from);
    }
    if (interval.to !== null && interval.to > from && interval.to < to) {
      boundaries.add(interval.to);
    }
  }
  const date = localDate(from, timezone);
  let midnight = localMidnight(date.year, date.month, date.day, timezone);
  if (midnight < from) {
    midnight = addLocalDays(midnight, 1, timezone);
  }
  while (midnight < to) {
    boundaries.add(midnight);
    midnight = addLocalDays(midnight, 1, timezone);
  }
  return [...boundaries].toSorted((left, right) => left - right);
};

const headcountAt = (
  intervals: readonly EnrollmentInterval[],
  at: number
): number =>
  intervals
    .filter(
      (interval) =>
        interval.from <= at && (interval.to === null || interval.to > at)
    )
    .reduce((total, interval) => total + interval.enrolled, 0);

const personDaysFor = (
  intervals: readonly EnrollmentInterval[],
  boundaries: readonly number[],
  timezone: string,
  days?: WeightedTotal
): number => {
  let personDays = 0;
  for (let index = 1; index < boundaries.length; index += 1) {
    const start = boundaries[index - 1];
    const end = boundaries[index];
    if (start === undefined || end === undefined || end <= start) {
      continue;
    }
    const date = localDate(start, timezone);
    const dayStart = localMidnight(date.year, date.month, date.day, timezone);
    const dayEnd = addLocalDays(dayStart, 1, timezone);
    const count = headcountAt(intervals, start);
    days?.add(count, end - start, dayEnd - dayStart);
    personDays += (count * (end - start)) / (dayEnd - dayStart);
  }
  return personDays;
};

/** Integrate effective enrollment over local calendar days, including partial days and DST. */
export const enrollmentExposure = (
  timeline: EnrollmentTimeline,
  from: number,
  to: number,
  timezone = "UTC",
  days?: WeightedTotal
): EnrollmentExposure => {
  const { intervals } = timeline;
  const covered =
    finiteInteger(from) &&
    finiteInteger(to) &&
    from < to &&
    enrollmentIsValid(timeline, from, to);
  if (!covered) {
    return { covered: false, personDays: null, enrolled: null };
  }
  const boundaries = enrollmentBoundaries(intervals, from, to, timezone);
  return {
    covered: true,
    personDays: personDaysFor(intervals, boundaries, timezone, days),
    enrolled: headcountAt(intervals, to - 1),
  };
};

const routeWindowKind = (route: RouteReading, window: WindowReading) =>
  window.kind ?? (route.billing === "quota" ? "quota" : "spend");

const logicalWindowKey = (route: RouteReading, window: WindowReading): string =>
  [
    route.provider,
    window.shared ? "shared" : route.account,
    window.bucket,
    window.unit,
    routeWindowKind(route, window),
  ].join("\u0000");

const validWindow = (window: WindowReading): boolean =>
  window.bucket.trim().length > 0 &&
  window.unit.trim().length > 0 &&
  Number.isFinite(window.remaining) &&
  window.remaining >= 0 &&
  Number.isFinite(window.observedAt) &&
  (window.limit === null ||
    (Number.isFinite(window.limit) && window.limit >= 0)) &&
  (window.periodMs === null ||
    (Number.isSafeInteger(window.periodMs) && window.periodMs > 0)) &&
  (window.resetAt === null || Number.isFinite(window.resetAt));

const windowsInReading = (reading: Reading, provider: string) => {
  const windows = new Map<string, WindowSample>();
  const compact = compactWindows(reading, provider);
  if (compact) {
    for (const w of compact) {
      windows.set(w.key, w);
    }
    return { windows, ambiguous: false };
  }
  let ambiguous = false;
  for (const route of reading.routes) {
    if (route.provider !== provider) {
      continue;
    }
    for (const window of route.windows) {
      if (!validWindow(window)) {
        ambiguous = true;
        continue;
      }
      const key = logicalWindowKey(route, window);
      const prior = windows.get(key);
      const sample: WindowSample = {
        key,
        provider,
        account: window.shared ? "shared" : route.account,
        bucket: window.bucket,
        unit: window.unit,
        kind: routeWindowKind(route, window),
        shared: window.shared,
        remaining: window.remaining,
        limit: window.limit,
        periodMs: window.periodMs,
        resetAt: window.resetAt,
        observedAt: window.observedAt,
        cadence: window.cadence,
        timeZone: window.timeZone,
        models: [route.model],
      };
      if (prior === undefined) {
        windows.set(key, sample);
        continue;
      }
      const models = [...new Set([...prior.models, route.model])].toSorted();
      if (
        prior.remaining !== sample.remaining ||
        prior.limit !== sample.limit ||
        prior.resetAt !== sample.resetAt ||
        prior.periodMs !== sample.periodMs
      ) {
        ambiguous = true;
      }
      windows.set(key, {
        ...prior,
        remaining: Math.min(prior.remaining, sample.remaining),
        observedAt: Math.max(prior.observedAt, sample.observedAt),
        models,
      });
    }
  }
  return { windows, ambiguous };
};

// Keep the last observation of each kind, including retired counters.
// Only adjacent captures need complete maps for the debit calculation.
const windowFacts = () => ({
  continuous: trackFirstReset(),
  observed: new Map<string, WindowSample>(),
  weekly: new Map<string, WindowSample>(),
  models: new Map<string, Set<string>>(),
});
type WindowFacts = ReturnType<typeof windowFacts>;
type Samples = Map<string, WindowFacts>;

const collectWindows = (
  reading: Reading,
  provider: string,
  facts: WindowFacts,
  ambiguous?: Set<number>,
  replaced = false
) => {
  const collection = windowsInReading(reading, provider);
  if (collection.ambiguous) {
    ambiguous?.add(reading.at);
  }
  for (const [key, sample] of collection.windows) {
    const models = facts.models.get(key) ?? new Set<string>();
    for (const model of sample.models) {
      models.add(model);
    }
    facts.models.set(key, models);
    if (replaced) {
      continue;
    }
    if (
      provider === "claude" &&
      sample.kind === "quota" &&
      !facts.continuous(key, sample)
    ) {
      ambiguous?.add(reading.at);
    }
    facts.observed.set(key, sample);
    if (
      sample.kind === "quota" &&
      sample.periodMs !== null &&
      sample.periodMs >= WEEK_PERIOD_MIN &&
      sample.periodMs <= WEEK_PERIOD_MAX
    ) {
      facts.weekly.set(key, sample);
    }
  }
  return collection.windows;
};

interface TransitionUsage {
  readonly delta: WindowDelta | null;
  readonly ambiguous: boolean;
}

// A Claude balance may precede its first reset. Only a previously
// reported boundary can establish a refill when the next clock is absent.
const fixedQuotaPair = (previous: WindowSample, current: WindowSample) =>
  current.provider === "claude" &&
  current.kind === "quota" &&
  previous.cadence === "fixed" &&
  current.cadence === "fixed" &&
  previous.periodMs !== null &&
  previous.periodMs === current.periodMs &&
  previous.limit !== null &&
  previous.limit === current.limit &&
  previous.observedAt <= current.observedAt;

const startsReportingReset = (previous: WindowSample, current: WindowSample) =>
  previous.resetAt === null &&
  current.resetAt !== null &&
  current.resetAt > current.observedAt &&
  current.periodMs !== null &&
  current.resetAt - current.observedAt <= current.periodMs + RESET_LEAD_MS &&
  (previous.remaining === previous.limit ||
    current.resetAt - current.periodMs <= previous.observedAt) &&
  fixedQuotaPair(previous, current);

const expiredIntoIdle = (previous: WindowSample, current: WindowSample) =>
  previous.resetAt !== null &&
  current.resetAt === null &&
  previous.resetAt <= current.observedAt &&
  current.remaining === current.limit &&
  fixedQuotaPair(previous, current);

const transitionUsage = (
  provider: string,
  key: string,
  previous: WindowSample,
  current: WindowSample,
  beforeAt: number,
  afterAt: number
): TransitionUsage => {
  if (
    current.kind !== "quota" &&
    !(current.shared && current.kind === "spend")
  ) {
    return { delta: null, ambiguous: false };
  }
  let from = beforeAt;
  let used = 0;
  let ambiguous = false;
  if (
    previous.resetAt === current.resetAt ||
    startsReportingReset(previous, current)
  ) {
    if (current.remaining <= previous.remaining) {
      used = previous.remaining - current.remaining;
    } else {
      ambiguous = true;
    }
  } else if (expiredIntoIdle(previous, current)) {
    return { delta: null, ambiguous: false };
  } else if (
    previous.resetAt !== null &&
    current.resetAt !== null &&
    previous.periodMs !== null &&
    current.periodMs !== null &&
    current.limit !== null &&
    previous.resetAt <= afterAt &&
    previous.resetAt <= current.observedAt &&
    current.resetAt > previous.resetAt &&
    Math.abs(current.resetAt - previous.resetAt - current.periodMs) <= MINUTE_MS
  ) {
    // Do not subtract a refill from usage. Count only the new cycle's observed use.
    from = Math.max(beforeAt, previous.resetAt);
    used = Math.max(0, current.limit - current.remaining);
  } else {
    ambiguous = true;
  }
  if (used <= 0 || afterAt < from) {
    return { delta: null, ambiguous };
  }
  return {
    ambiguous,
    delta: {
      modelScope: current.models,
      fixed: current.cadence === "fixed",
      provider,
      key,
      bucket: current.bucket,
      unit: current.unit,
      account: current.account,
      shared: current.shared,
      from,
      to: afterAt,
      cycleEnd: current.resetAt,
      periodMs: current.periodMs,
      used,
      limit: current.limit,
    },
  };
};

const dated = (
  rows: WindowDelta[],
  delta: WindowDelta,
  at: number,
  { prior, next }: { prior: number; next: number }
) => {
  if (prior > 0) {
    rows.push({ ...delta, from: at - 1, to: at - 1, used: prior });
  }
  if (next > 0) {
    rows.push({ ...delta, from: at, used: next });
  }
};

const splitDebits = (
  rows: WindowDelta[],
  first: number,
  previous: ReadonlyMap<string, WindowSample>,
  boundary: BoundaryUsage,
  atWeekStart: boolean
) => {
  const priorAt = boundary.at - 1;
  const changed = rows.splice(first);
  const seen = new Set<object>();
  for (const delta of changed) {
    if (boundary.undatedMeters.has(delta.bucket)) {
      // A continuing balance still measured the debit in this week.
      // Only the allocation across the sibling's refill is unknown.
      if (!atWeekStart) {
        rows.push({ ...delta, undated: true });
      }
      continue;
    }
    const combined = boundary.combined.get(delta.bucket);
    if (combined && atWeekStart) {
      if (!seen.has(combined)) {
        seen.add(combined);
        dated(rows, { ...delta, pooled: true }, boundary.at, combined);
      }
      continue;
    }
    const split = boundary.split.get(delta.bucket);
    if (!split) {
      rows.push(delta);
      continue;
    }
    // The entire shared debit belongs to its continuing cycle. At a
    // week boundary only the amounts on proven sides can be dated.
    if (!atWeekStart && split.prior + split.next < delta.used) {
      rows.push(delta);
      continue;
    }
    dated(rows, delta, boundary.at, split);
  }
  for (const meter of previous.values()) {
    const extra = boundary.recovered.get(meter.bucket);
    if (!extra) {
      continue;
    }
    rows.push({
      provider: meter.provider,
      account: meter.account,
      key: meter.key,
      bucket: meter.bucket,
      modelScope: meter.models.toSorted(),
      fixed: meter.cadence === "fixed",
      unit: meter.unit,
      shared: meter.shared,
      from: priorAt,
      to: priorAt,
      cycleEnd: meter.resetAt,
      periodMs: meter.periodMs,
      limit: meter.limit,
      pooled: extra.pooled,
      used: extra.used,
    });
  }
};

// A refill can erase spend at any point in a reporting week. If
// several different boundaries fall between observations, the same
// pair cannot date every debit. The meter check rejects that case.
const refillAt = (
  current: ReadonlyMap<string, WindowSample>,
  previous: ReadonlyMap<string, WindowSample>,
  weekStartAt: number | undefined
) => {
  let cut = weekStartAt;
  let continuing = false;
  for (const m of current.values()) {
    const prior = previous.get(m.key);
    if (m.kind !== "quota" || !prior) {
      continue;
    }
    if (prior.resetAt === m.resetAt || startsReportingReset(prior, m)) {
      continuing = true;
    } else if (prior.resetAt !== null) {
      cut ??= prior.resetAt;
    }
  }
  return continuing ? cut : undefined;
};

const crossingIndices = (
  weeks: readonly EpochRange[],
  readings: readonly Reading[]
) => {
  const crossings = new Map<number, number>();
  for (const { from } of weeks) {
    const index = readings.findIndex((r) => r.at >= from);
    if (index > 0) {
      crossings.set(index, from);
    }
  }
  return crossings;
};

const recordChanges = (
  provider: string,
  previous: ReadonlyMap<string, WindowSample>,
  current: ReadonlyMap<string, WindowSample>,
  before: Reading,
  after: Reading,
  deltas: WindowDelta[],
  ambiguous: Set<number>
) => {
  for (const [key, now] of current) {
    const prior = previous.get(key);
    if (!prior) {
      continue;
    }
    const usage = transitionUsage(
      provider,
      key,
      prior,
      now,
      before.at,
      after.at
    );
    if (usage.ambiguous) {
      ambiguous.add(after.at);
    }
    if (usage.delta) {
      deltas.push(usage.delta);
    }
  }
};

// A failed capture just before the week can leave no matching counter
// for recordChanges. A verified cycle opening in this week proves the use
// already visible in its first sample. Never assign an older debit to it.
const addOpeningDebits = (
  deltas: WindowDelta[],
  weeks: readonly EpochRange[],
  readings: readonly Reading[],
  provider: string,
  ambiguous: Set<number>
) => {
  const rows: WindowDelta[] = [];
  for (const { from, to } of weeks) {
    const index = readings.findIndex((row) => row.at >= from);
    const first = readings[index];
    if (!first || first.at >= to) {
      continue;
    }
    const before = readings[index - 1];
    const prior = before && windowsInReading(before, provider).windows;
    const opening = readings.findLast((row) => row.at === first.at) ?? first;
    for (const [key, sample] of windowsInReading(opening, provider).windows) {
      if (
        prior?.has(key) === true ||
        sample.kind !== "quota" ||
        sample.limit === null ||
        sample.remaining >= sample.limit
      ) {
        continue;
      }
      const { resetAt, periodMs } = sample;
      const start = cycleStart(
        sample,
        resetLead({ billing: "quota", provider })
      );
      if (start === undefined || start < from) {
        ambiguous.add(first.at);
        continue;
      }
      rows.push({
        provider: sample.provider,
        account: sample.account,
        bucket: sample.bucket,
        key,
        unit: sample.unit,
        fixed: sample.cadence === "fixed",
        shared: sample.shared,
        modelScope: sample.models.toSorted(),
        from: start,
        to: first.at,
        cycleEnd: resetAt,
        periodMs,
        used: sample.limit - sample.remaining,
        limit: sample.limit,
      });
    }
  }
  if (rows.length > 0) {
    deltas.push(...rows);
    deltas.sort((a, b) => a.to - b.to);
  }
};

const gapInsideHistory = (
  before: Reading,
  after: Reading,
  gap: number,
  sinceLastGap: boolean,
  opening: number | undefined
) => after.at - before.at > gap && !(sinceLastGap && opening === after.at);

const nobody: ReadonlySet<string> = new Set();
const deferredBy = ({ deferred = nobody }: AggregateHistoryOptions) => deferred;

const collectDeltas = (
  weeks: readonly EpochRange[],
  all: readonly Reading[],
  providers: readonly string[],
  maxSampleGapMs: number,
  sinceLastGap: boolean,
  demand: boolean,
  deferred: ReadonlySet<string>
) => {
  const boundaries = new Map<string, BoundaryUsage[]>();
  const cutoff = weeks.at(-1)?.to ?? 0;
  // A minute that the plan filled holds nothing of any other provider.
  const readings = asStored(all);
  const crossings = crossingIndices(weeks, readings);
  const samples: Samples = new Map();
  const deltasByProvider = new Map<string, ReturnType<typeof deltaHistory>>();
  const ambiguousAt = new Map<string, Set<number>>();
  for (const provider of providers) {
    const data = windowFacts();
    samples.set(provider, data);
    if (deferred.has(provider)) {
      continue;
    }
    const history = deltaHistory(demand);
    const deltas: WindowDelta[] = [];
    const splits: BoundaryUsage[] = [];
    boundaries.set(provider, splits);
    const ambiguous = new Set<number>();
    let last = new Map<string, WindowSample>();
    for (let index = 0; index < readings.length; index += 1) {
      const after = readings[index];
      if (!after) {
        continue;
      }
      // Offline fixtures can repeat a timestamp. The last map at that
      // instant supplies both transitions, but all models still count.
      const atIndex = index;
      while (readings[index + 1]?.at === after.at) {
        const duplicate = readings[index];
        if (duplicate) {
          collectWindows(duplicate, provider, data, ambiguous, true);
        }
        index += 1;
      }
      const previous = last;
      const current = collectWindows(
        readings[index] ?? after,
        provider,
        data,
        ambiguous
      );
      last = current;
      const before = readings[atIndex - 1];
      if (!before) {
        continue;
      }
      // An observation exactly at the opening starts the gauge's new
      // run. Only the elapsed gap is outside it. Still account for the
      // refill, its debits and any ambiguity in the transition itself.
      if (
        gapInsideHistory(
          before,
          after,
          maxSampleGapMs,
          sinceLastGap,
          crossings.get(atIndex)
        )
      ) {
        ambiguous.add(after.at);
      }
      history.append(deltas);
      deltas.length = 0;
      recordChanges(
        provider,
        previous,
        current,
        before,
        after,
        deltas,
        ambiguous
      );
      if (!deltas.length || after.at >= cutoff) {
        continue;
      }
      const cut = refillAt(current, previous, crossings.get(atIndex));
      if (cut === undefined) {
        continue;
      }
      const split = boundaryUsage(
        before,
        after,
        provider,
        cut,
        crossings.has(atIndex)
      );
      if (!split) {
        ambiguous.add(after.at);
        continue;
      }
      // Ledger counts terminal requests by admission quarter. Neither
      // those counts nor a momentary stream count can identify which
      // accounts spent an aggregate before their balances refilled.
      if (
        split.unplaceable ||
        [...split.recovered.values()].some((entry) => entry.pooled)
      ) {
        ambiguous.add(after.at);
      }
      splitDebits(deltas, 0, previous, split, crossings.has(atIndex));
      splits.push(split);
    }
    history.append(deltas);
    if (sinceLastGap) {
      addOpeningDebits(history.openings, weeks, readings, provider, ambiguous);
    }
    deltasByProvider.set(provider, history);
    ambiguousAt.set(provider, ambiguous);
  }
  return { deltasByProvider, ambiguousAt, samples, boundaries };
};

const selectSharedWeeklyKeys = (
  candidates: readonly WindowSample[],
  models: ReadonlyMap<string, ReadonlySet<string>>
): ReadonlySet<string> | null => {
  const shared = candidates.filter((sample) => sample.shared);
  if (shared.length === 0) {
    return null;
  }
  const common = shared.filter(
    (sample) => (models.get(sample.key)?.size ?? 0) > 1
  );
  const selection = common.length > 0 ? common : shared;
  const longest = Math.max(...selection.map((sample) => sample.periodMs ?? 0));
  return new Set(
    selection
      .filter((sample) => sample.periodMs === longest)
      .map((sample) => sample.key)
  );
};

const selectAccountWeeklyKeys = (
  candidates: readonly WindowSample[],
  models: ReadonlyMap<string, ReadonlySet<string>>
): ReadonlySet<string> => {
  const keysByAccount = new Map<string, WindowSample[]>();
  for (const sample of candidates) {
    const values = keysByAccount.get(sample.account) ?? [];
    values.push(sample);
    keysByAccount.set(sample.account, values);
  }
  const selected = new Set<string>();
  for (const values of keysByAccount.values()) {
    const common = values.filter(
      (sample) => (models.get(sample.key)?.size ?? 0) > 1
    );
    const selection = common.length > 0 ? common : values;
    const longest =
      common.length > 0
        ? Math.max(...selection.map((sample) => sample.periodMs ?? 0))
        : null;
    for (const sample of selection) {
      if (longest === null || sample.periodMs === longest) {
        selected.add(sample.key);
      }
    }
  }
  return selected;
};

const weeklyWindowKeys = (
  providerData: WindowFacts,
  unit: string | null
): ReadonlySet<string> => {
  const values = [...providerData.weekly.values()].filter(
    (sample) => unit === null || sample.unit === unit
  );
  return (
    selectSharedWeeklyKeys(values, providerData.models) ??
    selectAccountWeeklyKeys(values, providerData.models)
  );
};

const latestRoutes = (
  readings: readonly Reading[],
  provider: string,
  now: number,
  maxSampleGapMs: number
) => {
  const latest = readings.findLast((reading) => reading.at <= now);
  if (!latest) {
    return [];
  }
  const byAccount = new Map<string, RouteReading[]>();
  for (const route of latest.routes) {
    if (route.provider !== provider) {
      continue;
    }
    const routes = byAccount.get(route.account) ?? [];
    routes.push(route);
    byAccount.set(route.account, routes);
  }
  const consistent = consistentOwnership([...byAccount.values()].flat());
  return [...byAccount.values()].map((routes) => ({
    account: routes[0]?.account ?? "",
    connected: routes.every((route) => route.connected),
    healthy:
      consistent &&
      routes.every(
        (route) =>
          latest.unavailable !== true &&
          route.unavailable !== true &&
          route.connected &&
          route.healthy &&
          route.windows.length > 0 &&
          observedInTime(
            route,
            latest.at,
            answerThrough(countsEachLimit(provider, latest), latest.at, now),
            maxSampleGapMs,
            ...planBalance(
              countsEachLimit(provider, latest),
              latest.at,
              now,
              maxSampleGapMs
            )
          )
      ),
    routes,
  }));
};

const latestWindowSamples = (
  provider: string,
  keys: ReadonlySet<string>,
  readings: readonly Reading[],
  now: number
): readonly WindowSample[] => {
  // A capture replaces the inventory. Older buckets still explain usage
  // but a retired key or replaced plan cannot supply future capacity.
  const last = readings.findLast((reading) => reading.at <= now);
  if (!last) {
    return [];
  }
  return [...windowsInReading(last, provider).windows.values()].filter(
    (sample) => keys.has(sample.key)
  );
};

// Use exactly the counters selected for weekly burn. A bucket can
// appear on several models, but contributes only once per account.
// Keep individual limits until the exact reserve comparison.
const weeklyInventory = (
  routes: readonly RouteReading[],
  facts: ProviderWindowFacts
) => {
  if (facts.inferred !== true) {
    return;
  }
  const seen = new Set<string>();
  const accounts = new Map<string, number[]>();
  for (const route of routes) {
    for (const window of route.windows) {
      const key = logicalWindowKey(route, window);
      if (
        !facts.weeklyKeys.has(key) ||
        seen.has(key) ||
        window.limit === null
      ) {
        continue;
      }
      seen.add(key);
      const limits = accounts.get(route.account) ?? [];
      limits.push(window.limit);
      accounts.set(route.account, limits);
    }
  }
  return accounts;
};

// Keep the last observed common limit available even for stale input.
// Unequal allowances have no single representative account.
const weeklyTerms = (
  declared: number | null | undefined,
  latest: readonly WindowSample[],
  shared: boolean
) => {
  if (declared !== undefined) {
    return {
      weeklyCapacity: declared,
      missing: declared === null || !Number.isFinite(declared) || declared < 0,
    };
  }
  const totals = new Map<string, number>();
  for (const sample of latest) {
    if (sample.limit === null) {
      return { weeklyCapacity: null, missing: true };
    }
    const key = shared ? "shared" : sample.account;
    totals.set(key, (totals.get(key) ?? 0) + sample.limit);
  }
  const unique = new Set(totals.values());
  const [first] = unique;
  return {
    weeklyCapacity: unique.size === 1 ? (first ?? null) : null,
    inferred: !shared,
    missing: !latest.length,
  };
};

const providerFacts = (
  provider: string,
  terms: ProviderTerms | undefined,
  facts: WindowFacts,
  readings: readonly Reading[],
  now: number
): ProviderWindowFacts => {
  const weekly = [...facts.weekly.values()];
  const observed = [...facts.observed.values()];
  const spend = observed.filter(
    (sample) =>
      sample.shared && sample.kind === "spend" && sample.unit === "micros"
  );
  if (spend.length > 0) {
    // The same project appears on every key. Count its debits once and
    // never turn a calendar cap into a weekly per-key allowance.
    const uncertain = observed.some(
      (sample) =>
        sample.limit === null ||
        sample.limit <= 0 ||
        sample.periodMs === null ||
        sample.resetAt === null ||
        sample.kind === "quota"
    );
    return {
      unit: "micros",
      weeklyKeys: new Set(spend.map((sample) => sample.key)),
      sharedWeekly: true,
      weeklyCapacity: null,
      unknownLimit: uncertain || spend.length !== 1,
      ambiguous: uncertain || spend.length !== 1,
    };
  }
  const units = [...new Set(weekly.map((sample) => sample.unit))];
  let unit = terms?.unit ?? null;
  if (unit === null && units.length === 1) {
    unit = units[0] ?? null;
  }
  const chosen = weeklyWindowKeys(facts, unit);
  const relevant = weekly.filter((sample) => chosen.has(sample.key));
  const sharedWeekly =
    terms?.sharedCapacity === true || relevant.some((sample) => sample.shared);
  const latest = latestWindowSamples(provider, chosen, readings, now);
  const { weeklyCapacity, inferred, missing } = weeklyTerms(
    terms?.weeklyCapacityPerAccount,
    latest,
    sharedWeekly
  );
  const ambiguous =
    relevant.some(
      (sample) =>
        sample.resetAt === null ||
        sample.periodMs === null ||
        sample.limit === null
    ) ||
    observed.some(
      (sample) => sample.resetAt === null || sample.periodMs === null
    );
  return {
    unit,
    weeklyKeys: chosen,
    sharedWeekly,
    weeklyCapacity,
    inferred,
    unknownLimit:
      unit === null ||
      units.length > 1 ||
      observed.some(
        (sample) => sample.kind === "quota" && sample.unit !== unit
      ) ||
      observed.some((sample) => sample.limit === null) ||
      missing,
    ambiguous,
  };
};

const expectedBuckets = (from: number, to: number): readonly number[] => {
  const first = Math.floor(from / QUARTER_MS) * QUARTER_MS;
  const buckets: number[] = [];
  for (let bucket = first; bucket < to; bucket += QUARTER_MS) {
    buckets.push(bucket);
  }
  return buckets;
};

const operationsForPeriod = (
  operations: readonly OperationalBucket[],
  from: number,
  to: number
) =>
  operations.filter(
    (operation) => operation.bucket >= from && operation.bucket < to
  );

const operationsComplete = (
  operations: readonly OperationalBucket[],
  from: number,
  to: number,
  vouched?: ReadonlySet<number>
): boolean => {
  const observed = new Set(operations.map((operation) => operation.bucket));
  return expectedBuckets(from, to).every(
    (bucket) => observed.has(bucket) || vouched?.has(bucket) === true
  );
};

const sampleFresh = (
  reading: Reading,
  provider: string,
  referenceAt: number,
  maxSampleGapMs: number
): boolean => {
  if (reading.at > referenceAt || referenceAt - reading.at >= maxSampleGapMs) {
    return false;
  }
  const counted = countsEachLimit(provider, reading);
  const through = answerThrough(counted, reading.at, referenceAt);
  const balance = planBalance(counted, reading.at, referenceAt, maxSampleGapMs);
  const fresh = compactFresh(
    reading,
    provider,
    through,
    maxSampleGapMs,
    ...balance
  );
  if (fresh !== undefined) {
    return fresh;
  }
  const routes = reading.routes.filter((route) => route.provider === provider);
  if (routes.length === 0 || !consistentScopes(routes)) {
    return false;
  }
  return (
    reading.unavailable !== true &&
    routes.every(
      (route) =>
        route.unavailable !== true &&
        route.connected &&
        route.windows.length > 0 &&
        observedInTime(route, reading.at, through, maxSampleGapMs, ...balance)
    )
  );
};

const routeCoverage = (
  readings: readonly Reading[],
  provider: string,
  from: number,
  to: number,
  maxSampleGapMs: number,
  strict = false
): boolean => {
  const samples = readings.filter(
    (reading) => reading.at >= from && reading.at < to
  );
  if (samples.length < 2) {
    return false;
  }
  const [first] = samples;
  const last = samples.at(-1);
  if (!first || !last) {
    return false;
  }
  const longest = strict ? maxSampleGapMs - 1 : maxSampleGapMs;
  if (first.at - from > longest || to - last.at > longest) {
    return false;
  }
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1];
    const current = samples[index];
    if (!previous || !current || current.at - previous.at > longest) {
      return false;
    }
  }
  return samples.every((reading) =>
    sampleFresh(reading, provider, reading.at, maxSampleGapMs)
  );
};

// Replay needs an uninterrupted run. A missing close or a gap spanning
// a week boundary excludes the earlier week, never a later intact one.
const gaugeStart = (
  input: AggregateHistoryOptions,
  weeks: readonly EpochRange[],
  readings: readonly Reading[],
  provider: string,
  gap: number
) => {
  let next = weeks.at(-1)?.to ?? input.now;
  for (const { from, to } of weeks.toReversed()) {
    if (
      !operationsComplete(
        input.operations,
        from,
        to,
        input.vouched?.get(provider)
      ) ||
      !enrollmentExposure(input.enrollment, from, to, input.timezone).covered ||
      !routeCoverage(readings, provider, from, to, gap, true)
    ) {
      return to;
    }
    const last = readings.findLast((row) => row.at < to);
    if (!last || next - last.at >= gap) {
      return to;
    }
    next = readings.find((row) => row.at >= from)?.at ?? from;
  }
  return weeks[0]?.from ?? input.now;
};

// Deltas retain the observations across the opening boundary. Only the
// retained weeks and current inventory supply the gauge's units and limits.
const planningFacts = (
  input: AggregateHistoryOptions,
  readings: readonly Reading[],
  weeks: readonly EpochRange[],
  maxSampleGapMs: number,
  providerSamples: Samples,
  termsByProvider: ReadonlyMap<string, ProviderTerms>
) => {
  const starts = new Map<string, number>();
  const factsByProvider = new Map<string, ProviderWindowFacts>();
  for (const [provider, all] of providerSamples) {
    const from =
      input.sinceLastGap === true
        ? gaugeStart(input, weeks, readings, provider, maxSampleGapMs)
        : undefined;
    if (from !== undefined) {
      starts.set(provider, from);
    }
    const retained =
      from === undefined ? readings : readings.filter((r) => r.at >= from);
    let samples = all;
    if (
      retained.length !== readings.length &&
      !deferredBy(input).has(provider)
    ) {
      samples = windowFacts();
      for (const [index, reading] of retained.entries()) {
        collectWindows(
          reading,
          provider,
          samples,
          undefined,
          retained[index + 1]?.at === reading.at
        );
      }
    }
    factsByProvider.set(
      provider,
      providerFacts(
        provider,
        termsByProvider.get(provider),
        samples,
        retained,
        input.now
      )
    );
  }
  return { starts, factsByProvider };
};

const overlapFraction = (
  delta: WindowDelta,
  from: number,
  to: number,
  burn?: WeightedTotal
): number => {
  // A debit already visible at refill has no elapsed duration. Count it
  // once in the half-open period containing the start of the new cycle.
  if (delta.from === delta.to) {
    const inside = from <= delta.from && delta.from < to;
    if (inside) {
      burn?.add(delta.used, 1, 1);
    }
    return inside ? 1 : 0;
  }
  const overlap = Math.max(
    0,
    Math.min(delta.to, to) - Math.max(delta.from, from)
  );
  burn?.add(delta.used, overlap, delta.to - delta.from);
  return delta.to > delta.from ? overlap / (delta.to - delta.from) : 0;
};

const localHourKey = (epochMs: number, timezone: string): string => {
  const parts = zonedParts(epochMs, timezone);
  const hour = String(parts.hour).padStart(2, "0");
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}T${hour}:00${parts.offset}`;
};

interface CycleUsage {
  readonly pooled?: boolean | undefined;
  readonly pool?: string | undefined;
  readonly account: string;
  readonly modelScope: readonly string[];
  readonly shared: boolean;
  readonly window: string;
  readonly cycleEnd: number;
  readonly periodMs: number;
  readonly demand: WeightedTotal;
  readonly capacity: number;
}

const cycleKey = (
  delta: WindowDelta,
  slice: { key: string; from: number } | undefined
) => {
  if (slice) {
    return JSON.stringify([slice.key, slice.from]);
  }
  return delta.pooled === true
    ? JSON.stringify(["recovered", delta.modelScope, delta.cycleEnd])
    : `${delta.bucket}\u0000${delta.cycleEnd}`;
};

// An account without a shorter limit can take this work, so no sum of
// short windows bounds it. The minute replay still enforces each one.
const relievedByWeekly = (
  { fixed, shared, modelScope }: WindowDelta,
  period: number,
  weeklyModels: ReadonlySet<string>
) =>
  fixed &&
  !shared &&
  period < WEEK_PERIOD_MIN &&
  modelScope.every((model) => weeklyModels.has(model));

const overlaps = (delta: WindowDelta, range: EpochRange) =>
  delta.from < range.to && delta.to >= range.from;

const collectCycleUsage = (
  range: EpochRange,
  deltas: Iterable<WindowDelta>,
  unit: string | null,
  limits: FixedLimits,
  weeklyModels: ReadonlySet<string>
): ReadonlyMap<string, CycleUsage> => {
  const split = splitWindows(limits);
  const usage = new Map<string, CycleUsage>();
  for (const delta of deltas) {
    if (
      delta.unit !== unit ||
      delta.cycleEnd === null ||
      delta.periodMs === null ||
      delta.limit === null
    ) {
      continue;
    }
    if (
      !overlaps(delta, range) ||
      relievedByWeekly(delta, delta.periodMs, weeklyModels)
    ) {
      continue;
    }
    const slice =
      delta.fixed && !delta.shared
        ? split(delta.modelScope, delta.unit, delta.periodMs, delta.to)
        : undefined;
    if (slice && delta.undated === true) {
      continue;
    }
    const key = cycleKey(delta, slice);
    const previous = usage.get(key);
    const demand = previous?.demand ?? weightedTotal();
    if (overlapFraction(delta, range.from, range.to, demand) <= 0) {
      continue;
    }
    usage.set(key, {
      account: delta.account,
      pooled: delta.pooled,
      modelScope: delta.modelScope,
      shared: delta.shared,
      pool: slice?.key,
      window: slice ? key : delta.bucket,
      cycleEnd: slice ? slice.from + delta.periodMs : delta.cycleEnd,
      periodMs: delta.periodMs,
      demand,
      capacity: Math.min(previous?.capacity ?? delta.limit, delta.limit),
    });
  }
  return usage;
};

// Compare the same coincident burst to the capacity of the whole pool.
// Shared buckets already have one series. Independent counters can be
// added only across distinct accounts with matching scope and resets.
const coincidentCycles = (cycles: ReadonlyMap<string, CycleUsage>) => {
  const groups = Map.groupBy(cycles.values(), (cycle) =>
    JSON.stringify([
      cycle.shared,
      cycle.pool,
      cycle.modelScope,
      cycle.cycleEnd,
      cycle.periodMs,
      cycle.capacity,
    ])
  );
  const result: CycleUsage[] = [];
  for (const group of groups.values()) {
    const [first] = group;
    if (
      !first ||
      first.shared ||
      group.length === 1 ||
      new Set(group.map((item) => (item.pooled === true ? item : item.account)))
        .size !== group.length
    ) {
      result.push(...group);
      continue;
    }
    const demand = weightedTotal();
    for (const item of group) {
      demand.combine(item.demand.total);
    }
    result.push({
      ...first,
      demand,
      window: JSON.stringify(group.map((item) => item.window).toSorted()),
    });
  }
  return result;
};

const peaksFromCycles = (
  range: EpochRange,
  cycles: ReadonlyMap<string, CycleUsage>,
  enrollment: EnrollmentTimeline,
  timezone: string
): Map<string, ProjectionPeak> => {
  const peaks = new Map<string, ProjectionPeak>();
  for (const cycle of coincidentCycles(cycles)) {
    const at = cycle.cycleEnd - cycle.periodMs;
    // A week can cut a single balance in two. Identify the actual cycle
    // independently of which eligible accounts spent in either half.
    const crossing =
      cycle.pool === undefined && (at < range.from || cycle.cycleEnd > range.to)
        ? JSON.stringify([
            "cycle",
            cycle.shared ? cycle.window : cycle.modelScope,
            cycle.capacity,
            at,
            cycle.cycleEnd,
          ])
        : undefined;
    recordPeak(
      peaks,
      {
        window: cycle.window,
        cycleEnd: cycle.cycleEnd,
        shared: cycle.shared,
        models: cycle.modelScope,
        pool: cycle.pool,
        crossing,
        interval: `reset:${localHourKey(at, timezone)}:${cycle.periodMs}`,
        at,
        enrolled: headcountAt(enrollment.intervals, Math.max(at, range.from)),
        capacityPerAccount: cycle.capacity,
      },
      cycle.demand
    );
  }
  return peaks;
};

const appendZeroUsagePeaks = (
  provider: string,
  range: EpochRange,
  readings: readonly Reading[],
  unit: string | null,
  enrollment: EnrollmentTimeline,
  timezone: string,
  cycleUsage: ReadonlyMap<string, CycleUsage>,
  peaks: Map<string, ProjectionPeak>
): void => {
  const latest = readings.findLast((reading) => reading.at < range.to);
  if (!latest) {
    return;
  }
  for (const route of latest.routes) {
    if (route.provider !== provider) {
      continue;
    }
    for (const window of route.windows) {
      if (
        routeWindowKind(route, window) !== "quota" ||
        window.unit !== unit ||
        window.limit === null ||
        window.resetAt === null ||
        window.periodMs === null
      ) {
        continue;
      }
      const key = `${window.bucket}\u0000${window.resetAt}`;
      if (cycleUsage.has(key) || peaks.has(window.bucket)) {
        continue;
      }
      const at = window.resetAt - window.periodMs;
      peaks.set(window.bucket, {
        window: window.bucket,
        shared: window.shared,
        models: [route.model],
        interval: `reset:${localHourKey(at, timezone)}:${window.periodMs}`,
        at,
        enrolled: headcountAt(enrollment.intervals, Math.max(at, range.from)),
        demand: 0,
        capacityPerAccount: window.limit,
      });
    }
  }
};

const meteredProject = (facts: ProviderWindowFacts) =>
  facts.sharedWeekly &&
  facts.unit === "micros" &&
  facts.weeklyCapacity === null;

const weeklyMetrics = (
  provider: string,
  range: EpochRange,
  readings: readonly Reading[],
  deltas: Iterable<WindowDelta>,
  facts: ProviderWindowFacts,
  burn: WeightedTotal,
  enrollment: EnrollmentTimeline,
  timezone: string,
  { limits, weeklyModels }: ReturnType<typeof currentInventory>
): WeeklyMetrics => {
  let weeklyBurn = 0;
  for (const delta of deltas) {
    if (facts.weeklyKeys.has(delta.key) && delta.unit === facts.unit) {
      weeklyBurn +=
        delta.used * overlapFraction(delta, range.from, range.to, burn);
    }
  }
  const cycleUsage = collectCycleUsage(
    range,
    deltas,
    facts.unit,
    limits,
    weeklyModels
  );
  const peaks = peaksFromCycles(range, cycleUsage, enrollment, timezone);
  appendZeroUsagePeaks(
    provider,
    range,
    readings,
    facts.unit,
    enrollment,
    timezone,
    cycleUsage,
    peaks
  );
  return {
    burn: weeklyBurn,
    peaks: [...peaks.values()].toSorted((a, b) => a.at - b.at),
  };
};

const currentInventory = (
  facts: ProviderWindowFacts,
  readings: readonly Reading[],
  provider: string,
  now: number,
  maxSampleGapMs: number
) => {
  const accounts = latestRoutes(readings, provider, now, maxSampleGapMs);
  const healthy = accounts.filter((account) => account.healthy);
  const routes = healthy.flatMap((account) => account.routes);
  const weeklyByAccount = weeklyInventory(routes, facts);
  return {
    weeklyByAccount,
    weeklyLimits: weeklyByAccount && [...weeklyByAccount.values()].flat(),
    missingWeekly:
      weeklyByAccount !== undefined && weeklyByAccount.size !== healthy.length,
    paid: accounts.length,
    healthy: healthy.length,
    limits: fixedLimits(routes),
    weeklyModels: new Set(routes.filter(weeklyOnly).map((r) => r.model)),
    incomparable: !comparableWindows(routes),
    healthyModels: healthy.map(
      (account) => new Set(account.routes.map((r) => r.model))
    ),
  };
};

export const operationHasBlocked = (
  operations: readonly OperationalBucket[],
  provider: string
): boolean =>
  operations.some(
    (operation) => operation.provider === provider && operation.blocked > 0
  );

const inventoryTime = (
  input: AggregateHistoryOptions,
  latest: Reading | undefined,
  weekFrom: number,
  maxSampleGapMs: number
) => {
  // Offline training can end just before the opening refill. Evaluate
  // that inventory at the close of the last week, keeping the age bound.
  const closing =
    input.coincident === true &&
    input.now === weekFrom &&
    latest !== undefined &&
    latest.at < input.now;
  const asOf = closing ? input.now - 1 : input.now;
  const gap = closing ? maxSampleGapMs - 1 : maxSampleGapMs;
  return { asOf, gap };
};

/**
 * Builds week-level projection inputs from private minute readings, enrollment intervals and
 * sealed operational buckets. Time boundaries follow a supplied local calendar and zone.
 */
const aggregate = (
  input: AggregateHistoryOptions,
  demand: boolean
): HistoryAggregate => {
  const timezone = input.timezone ?? "UTC";
  const weekStartsOn = input.weekStartsOn ?? 1;
  const periodCount = input.periodCount ?? 6;
  const maxSampleGapMs = input.maxSampleGapMs ?? DEFAULT_MAX_SAMPLE_GAP_MS;
  const priceMaxAgeMs = input.priceMaxAgeMs ?? DEFAULT_PRICE_MAX_AGE_MS;
  if (!Number.isSafeInteger(input.now)) {
    throw new RangeError("now must be an epoch-millisecond integer");
  }
  if (!Number.isInteger(periodCount) || periodCount < 1 || periodCount > 104) {
    throw new RangeError("periodCount must be between one and 104");
  }
  if (!Number.isSafeInteger(maxSampleGapMs) || maxSampleGapMs < MINUTE_MS) {
    throw new RangeError("maxSampleGapMs must be at least one minute");
  }
  if (!Number.isSafeInteger(priceMaxAgeMs) || priceMaxAgeMs <= 0) {
    throw new RangeError("priceMaxAgeMs must be a positive integer");
  }

  const readings = input.readings.toSorted((left, right) => left.at - right.at);
  const names = new Set(input.providers.map((provider) => provider.provider));
  for (const reading of readings) {
    for (const id of providersOf(reading)) {
      names.add(id);
    }
  }
  const providers = [...names].toSorted();
  const termsByProvider = new Map(
    input.providers.map((terms) => [terms.provider, terms])
  );
  const ranges = weekRanges(input.now, periodCount, timezone, weekStartsOn);
  const deltas = collectDeltas(
    ranges.completed,
    readings,
    providers,
    maxSampleGapMs,
    input.sinceLastGap === true,
    demand,
    deferredBy(input)
  );
  const providerSamples = deltas.samples;
  const { starts, factsByProvider } = planningFacts(
    input,
    readings,
    ranges.completed,
    maxSampleGapMs,
    providerSamples,
    termsByProvider
  );
  const totals = new Map<
    ProviderPeriod,
    { days: WeightedTotal; burn: WeightedTotal }
  >();
  const debitCutoff =
    input.coincident === true ? ranges.current.from : Infinity;
  const measure = demand ? weeklyMetrics : () => ({ burn: 0, peaks: [] });
  // Whoever doesn't count each limit gets its gaps as they are.
  const stored = asStored(readings);
  const rowsOf = (provider: string) =>
    deferredBy(input).has(provider) ? readings : stored;
  const periodRows: HistoricalPeriod[] = ranges.completed.map((range) => {
    const days = weightedTotal();
    const enrollment = enrollmentExposure(
      input.enrollment,
      range.from,
      range.to,
      timezone,
      days
    );
    const operationRows = operationsForPeriod(
      input.operations,
      range.from,
      range.to
    );
    const providerRows: Record<string, ProviderPeriod> = {};
    const recorded = (provider = "") =>
      operationsComplete(
        input.operations,
        range.from,
        range.to,
        input.vouched?.get(provider)
      );
    let allProvidersCovered = true;
    for (const provider of providers) {
      const opsComplete = recorded(provider);
      const own = rowsOf(provider);
      const providerReadings = own.filter(
        (reading) =>
          reading.at >= range.from &&
          reading.at < range.to &&
          includesProvider(reading, provider)
      );
      const covered = routeCoverage(
        own,
        provider,
        range.from,
        range.to,
        maxSampleGapMs
      );
      allProvidersCovered &&= covered;
      const relevantOps = operationRows.filter(
        (operation) =>
          operation.provider === provider || operation.provider === ""
      );
      const facts = factsByProvider.get(provider);
      if (facts === undefined) {
        throw new Error(`No quota facts for provider ${provider}`);
      }
      const inventory = currentInventory(
        facts,
        own.filter((reading) => reading.at < range.to),
        provider,
        range.to - 1,
        maxSampleGapMs
      );
      const burn = weightedTotal();
      const metrics = measure(
        provider,
        range,
        own,
        deltas.deltasByProvider.get(provider)?.within(range, debitCutoff) ?? [],
        facts,
        burn,
        input.enrollment,
        timezone,
        inventory
      );
      const ambiguityTimes =
        deltas.ambiguousAt.get(provider) ?? new Set<number>();
      const resetsAmbiguous =
        facts.ambiguous ||
        [...ambiguityTimes].some((at) => at >= range.from && at < range.to);
      const complete =
        range.to <= input.now && covered && enrollment.covered && opsComplete;
      providerRows[provider] = {
        ...metrics,
        boundaries: deltas.boundaries
          .get(provider)
          ?.filter((b) => b.at >= range.from && b.at < range.to),
        from: range.from,
        to: range.to,
        complete,
        enrolled: enrollment.enrolled ?? 0,
        personWeeks:
          enrollment.personDays === null ? 0 : enrollment.personDays / 7,
        paid: inventory.paid,
        healthy: inventory.healthy,
        healthyModels: inventory.healthyModels,
        weeklyLimits: inventory.weeklyLimits,
        limits: inventory.limits,
        incomparable: inventory.incomparable,
        resetsAmbiguous,
        unknownLimit: facts.unknownLimit || inventory.missingWeekly,
        blockedWorkUnquantified:
          !opsComplete || operationHasBlocked(relevantOps, provider),
        readings: providerReadings,
        operations: relevantOps,
      };
      totals.set(providerRows[provider], { days, burn });
    }
    const complete =
      range.to <= input.now &&
      enrollment.covered &&
      recorded() &&
      allProvidersCovered;
    return {
      ...range,
      complete,
      enrolled: enrollment.enrolled,
      personDays: enrollment.personDays,
      personWeeks:
        enrollment.personDays === null ? null : enrollment.personDays / 7,
      providers: providerRows,
    };
  });

  const currentEnrollment = enrollmentExposure(
    input.enrollment,
    Math.max(input.enrollment.since, ranges.current.from),
    input.now + 1,
    timezone
  );
  const latest = readings.at(-1);
  const { asOf, gap } = inventoryTime(
    input,
    latest,
    ranges.current.from,
    maxSampleGapMs
  );
  const projectionProviders: ProjectionProvider[] = providers.map(
    (provider) => {
      const facts = factsByProvider.get(provider);
      if (facts === undefined) {
        throw new Error(`No quota facts for provider ${provider}`);
      }
      const terms = termsByProvider.get(provider);
      const inventory = currentInventory(facts, readings, provider, asOf, gap);
      const stale =
        latest === undefined || !sampleFresh(latest, provider, asOf, gap);
      const monthlyUsdPerAccount =
        terms?.priceAsOf !== null &&
        terms?.priceAsOf !== undefined &&
        terms.priceAsOf <= input.now &&
        input.now - terms.priceAsOf <= priceMaxAgeMs
          ? terms.monthlyUsdPerAccount
          : null;
      const fixedMonthlyUsd =
        terms?.priceAsOf !== null &&
        terms?.priceAsOf !== undefined &&
        terms.priceAsOf <= input.now &&
        input.now - terms.priceAsOf <= priceMaxAgeMs
          ? terms.fixedMonthlyUsd
          : null;
      const firstProviderSample = readings.find((reading) =>
        includesProvider(reading, provider)
      )?.at;
      const eligiblePeriods = periodRows.filter(
        (period) =>
          period.from >=
          Math.max(
            input.enrollment.since,
            firstProviderSample ?? input.now,
            starts.get(provider) ?? Number.NEGATIVE_INFINITY
          )
      );
      const providerPeriods = eligiblePeriods.map((period) => {
        const record = period.providers[provider];
        return withWeeklyRate(
          {
            complete: record?.complete ?? false,
            healthy: record?.healthy,
            healthyModels: record?.healthyModels,
            weeklyLimits: record?.weeklyLimits,
            limits: record?.limits,
            incomparable: record?.incomparable,
            boundaries: record?.boundaries,
            resetsAmbiguous: record?.resetsAmbiguous ?? false,
            enrolled: record?.enrolled ?? 0,
            personWeeks: record?.personWeeks ?? 0,
            burn: record?.burn ?? 0,
            peaks: record?.peaks ?? [],
          },
          record && totals.get(record)
        );
      });
      const resetsAmbiguous = eligiblePeriods.some(
        (period) => period.providers[provider]?.resetsAmbiguous ?? false
      );
      const blockedWorkUnquantified = eligiblePeriods.some(
        (period) => period.providers[provider]?.blockedWorkUnquantified ?? true
      );
      return {
        provider,
        paid: inventory.paid,
        healthy: inventory.healthy,
        healthyModels: inventory.healthyModels,
        weeklyLimits: inventory.weeklyLimits,
        limits: inventory.limits,
        incomparable: inventory.incomparable,
        monthlyUsdPerAccount,
        fixedMonthlyUsd,
        sharedCapacity: facts.sharedWeekly,
        metered: meteredProject(facts),
        weeklyByAccount: inventory.weeklyByAccount,
        weeklyCapacityPerAccount: facts.weeklyCapacity,
        periods: providerPeriods,
        stale,
        resetsAmbiguous,
        unknownLimit:
          facts.unknownLimit ||
          inventory.missingWeekly ||
          eligiblePeriods.some(
            (period) => period.providers[provider]?.unknownLimit === true
          ),
        blockedWorkUnquantified,
      };
    }
  );

  return {
    asOf: input.now,
    timezone,
    weekStartsOn,
    currentEnrolled: currentEnrollment.covered
      ? currentEnrollment.enrolled
      : null,
    currentWeek: ranges.current,
    periods: periodRows,
    providers: projectionProviders,
    otherMonthlyUsd: input.otherMonthlyUsd ?? null,
  };
};

export const aggregateHistory = (input: AggregateHistoryOptions) =>
  aggregate(input, true);

// The live pass supplies inventory and flags only. It must still check
// every transition, opening debit and ambiguity. Only the closed pass
// supplies demand to the planner, so never expose live period metrics.
export const currentHistory = (input: AggregateHistoryOptions) => {
  const { periods, providers, ...current } = aggregate(input, false);
  return {
    ...current,
    providers: providers.map(({ periods: ignored, ...provider }) => provider),
  };
};

/** Convert a weekly calendar exposure to person-weeks without rounding fractional enrollment. */
export const personWeeks = (personDays: number): number => {
  if (!Number.isFinite(personDays) || personDays < 0) {
    throw new RangeError("personDays must be finite and non-negative");
  }
  return personDays / 7;
};

/** Stable local hour labels distinguish repeated clock hours during the autumn DST change. */
export const localHour = (epochMs: number, timezone: string): string =>
  localHourKey(epochMs, timezone);
