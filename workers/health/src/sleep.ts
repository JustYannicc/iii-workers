// Nights: the sessions the store keeps, each day's chosen by source priority, and the readings
// derived from them over windows of days (debt, timing, regularity), kept here once so the score,
// briefings and the evening routine read the same numbers against the same sleep need.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { listSleep, sleepStats, StageSeconds, StageSpan } from "./contracts.ts";
import type {
  Sleep,
  SleepWindow,
  StageSeconds as StageSecondsType,
} from "./contracts.ts";
import { freshness } from "./freshness.ts";
import type { Building } from "./read.ts";
import {
  inOrder,
  note,
  Numbers,
  parseJson,
  providerOf,
  rankOf,
} from "./read.ts";
import { asleepSeconds, toInstant } from "./rows.ts";
import { settings } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { sleepRows } from "./store.ts";
import { unavailable } from "./write.ts";

const DAY = 86_400_000;
const MINUTE = 60_000;
const SLEEPING = new Set(["light", "deep", "rem", "asleep"]);

type Span = typeof StageSpan.Type;

/** The moment an instant names: instants with different offsets do not sort as text. */
const at = (instant: string) => Date.parse(instant);

/** When sleep began and ended, and how often it broke, from the spans of stages. */
/** When sleep began and ended and how often it broke; undefined without a span of sleep. */
const timingOf = (
  spans: readonly Span[]
):
  | { asleep_at: string; interruptions: number; woke_at: string }
  | undefined => {
  const ordered = spans.toSorted((a, b) => at(a.start) - at(b.start));
  const asleep = ordered.filter((span) => SLEEPING.has(span.stage));
  const [first] = asleep;
  const last = asleep.at(-1);
  if (first === undefined || last === undefined) {
    return undefined;
  }
  const inside = ordered.filter(
    (span) => at(span.start) >= at(first.start) && at(span.end) <= at(last.end)
  );
  let interruptions = 0;
  let previousAsleep = true;
  for (const span of inside) {
    const sleeping = SLEEPING.has(span.stage);
    if (!sleeping && previousAsleep && span.stage === "awake") {
      interruptions += 1;
    }
    previousAsleep = sleeping;
  }
  return { asleep_at: first.start, interruptions, woke_at: last.end };
};

const nights = (
  from: string,
  to: string,
  only: readonly number[] | undefined,
  withStages: boolean
) =>
  Effect.gen(function* nightsRun() {
    const { priority } = yield* settings.get;
    const provider = yield* providerOf;
    const rank = rankOf(priority, "sleep");
    const rows = yield* sleepRows(from, to, only).pipe(
      Effect.mapError(unavailable)
    );
    const sessions = rows.map((row) => {
      const stageSeconds: StageSecondsType = parseJson(
        StageSeconds,
        row.stage_seconds,
        {}
      );
      const spans = parseJson(Schema.Array(StageSpan), row.stages, []);
      const session: Building<Sleep> = {
        asleep_seconds: asleepSeconds(stageSeconds),
        chosen: false,
        date: row.date,
        details: parseJson(Numbers, row.details, {}),
        end: toInstant(row.end_ms),
        in_bed_seconds: (row.end_ms - row.start_ms) / 1000,
        key: row.key,
        offset: row.offset_min,
        source: row.source,
        stage_seconds: stageSeconds,
        start: toInstant(row.start_ms),
      };
      const timing = timingOf(spans);
      if (timing !== undefined) {
        session.asleep_at = timing.asleep_at;
        session.interruptions = timing.interruptions;
        session.woke_at = timing.woke_at;
      }
      if (stageSeconds.awake !== undefined) {
        session.awake_seconds = stageSeconds.awake;
      }
      if (row.score !== null) {
        session.score = row.score;
      }
      if (withStages) {
        session.stages = spans;
      }
      return session;
    });
    // Per day, every session of the source that ranks first (its naps too) is the day's sleep.
    const best = new Map<
      string,
      { asleep: number; rank: number; source: number }
    >();
    for (const session of sessions) {
      const mine = {
        asleep: session.asleep_seconds,
        rank: rank(provider(session.source)),
        source: session.source,
      };
      const held = best.get(session.date);
      if (
        held === undefined ||
        mine.rank < held.rank ||
        (mine.rank === held.rank && mine.asleep > held.asleep)
      ) {
        best.set(session.date, mine);
      }
    }
    return sessions.map((session) => ({
      ...session,
      chosen: best.get(session.date)?.source === session.source,
    }));
  });

export const listSleepLive = implement(
  listSleep,
  ({ from, sources: only, stages, to }) =>
    Effect.gen(function* listing() {
      yield* inOrder(from, to);
      const sessions = yield* nights(from, to, only, stages === true);
      yield* note({ sessions: sessions.length });
      return { ...(yield* freshness(only)), sessions };
    })
);

const dayBefore = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - days * DAY)
    .toISOString()
    .slice(0, 10);

/** Minutes after local midnight of an instant at an offset. */
const clockMinutes = (instant: string, offset: number) =>
  ((((Date.parse(instant) + offset * MINUTE) % DAY) + DAY) % DAY) / MINUTE;

// Times of night are measured from noon, so 23:30 and 00:30 are an hour apart, not 23.
const fromNoon = (minutes: number) => (minutes + 720) % 1440;
const toClock = (fromNoonMinutes: number) => {
  const minutes = Math.round((fromNoonMinutes + 720) % 1440) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
};

const mean = (values: readonly number[]) =>
  values.length === 0
    ? undefined
    : values.reduce((total, value) => total + value, 0) / values.length;

const median = (values: readonly number[]): number | undefined => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) {
    return undefined;
  }
  return sorted.length % 2 === 1
    ? sorted[middle]
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

/** Median absolute deviation from the median: one late night does not swamp it. */
const deviation = (values: readonly number[]) => {
  const centre = median(values);
  return centre === undefined || values.length < 2
    ? undefined
    : median(values.map((value) => Math.abs(value - centre)));
};

const round = (value: number | undefined) =>
  value === undefined ? undefined : Math.round(value * 10) / 10;

interface Night {
  readonly asleep: number;
  readonly bed: number;
  readonly date: string;
  readonly inBed: number;
  readonly score: number | undefined;
  readonly wake: number;
}

/** The day's chosen sessions as one night: all their sleep, the longest one's timing. */
const nightOf = (
  date: string,
  sessions: readonly Sleep[]
): Night | undefined => {
  const [main] = sessions.toSorted(
    (a, b) => b.asleep_seconds - a.asleep_seconds
  );
  if (main === undefined) {
    return undefined;
  }
  return {
    asleep: sessions.reduce((total, one) => total + one.asleep_seconds, 0) / 60,
    bed: fromNoon(clockMinutes(main.asleep_at ?? main.start, main.offset)),
    date,
    inBed: sessions.reduce((total, one) => total + one.in_bed_seconds, 0) / 60,
    score: main.score,
    wake: fromNoon(clockMinutes(main.woke_at ?? main.end, main.offset)),
  };
};

/**
 * Debt night by night, oldest first: a shortfall adds, a surplus repays at the ratio up to the
 * cap, and it never goes below zero.
 */
const debtAfter = (nightsInOrder: readonly Night[], current: Settings) => {
  let debt = 0;
  for (const night of nightsInOrder) {
    const shortfall = Math.max(0, current.sleep_need_minutes - night.asleep);
    const repaid = Math.min(
      Math.max(0, night.asleep - current.sleep_need_minutes) *
        current.sleep_repay_ratio,
      current.sleep_repay_cap_minutes
    );
    debt = Math.max(0, debt + shortfall - repaid);
  }
  return debt;
};

/** 100 minus two thirds of the average of the bed and wake deviations, between 0 and 100. */
const regularityOf = (bed: number | undefined, wake: number | undefined) =>
  bed === undefined || wake === undefined
    ? undefined
    : Math.max(0, Math.min(100, 100 - ((bed + wake) / 2) * (100 / 150)));

const windowOf = (
  date: string,
  days: number,
  current: Settings,
  all: readonly Night[]
): SleepWindow => {
  const from = dayBefore(date, days - 1);
  const inside = all.filter(
    (night) => night.date >= from && night.date <= date
  );
  const scores = inside.flatMap((night) =>
    night.score === undefined ? [] : [night.score]
  );
  const bed = mean(inside.map((night) => night.bed));
  const wake = mean(inside.map((night) => night.wake));
  const bedSpread = deviation(inside.map((night) => night.bed));
  const wakeSpread = deviation(inside.map((night) => night.wake));
  const window: Building<SleepWindow> = {
    days,
    debt_minutes: Math.round(debtAfter(inside, current)),
    from,
    need_minutes: current.sleep_need_minutes,
    nights: inside.length,
  };
  const asleep = round(mean(inside.map((night) => night.asleep)));
  if (asleep !== undefined) {
    window.asleep_minutes = asleep;
  }
  const inBed = round(mean(inside.map((night) => night.inBed)));
  if (inBed !== undefined) {
    window.in_bed_minutes = inBed;
  }
  if (bed !== undefined) {
    window.bedtime = toClock(bed);
  }
  if (wake !== undefined) {
    window.wake = toClock(wake);
  }
  const bedDeviation = round(bedSpread);
  if (bedDeviation !== undefined) {
    window.bedtime_deviation_minutes = bedDeviation;
  }
  const wakeDeviation = round(wakeSpread);
  if (wakeDeviation !== undefined) {
    window.wake_deviation_minutes = wakeDeviation;
  }
  const regularity = round(regularityOf(bedSpread, wakeSpread));
  if (regularity !== undefined) {
    window.regularity = regularity;
  }
  const score = round(mean(scores));
  if (score !== undefined) {
    window.score = score;
  }
  return window;
};

export const sleepStatsLive = implement(
  sleepStats,
  ({ date, windows = [14, 90] }) =>
    Effect.gen(function* stats() {
      const current = yield* settings.get;
      const longest = Math.max(...windows);
      const sessions = yield* nights(
        dayBefore(date, longest - 1),
        date,
        undefined,
        false
      );
      const byDay = Object.groupBy(
        sessions.filter((session) => session.chosen),
        (session) => session.date
      );
      const all = Object.entries(byDay)
        .flatMap(([day, list]) => {
          const night = nightOf(day, list ?? []);
          return night === undefined ? [] : [night];
        })
        .toSorted((a, b) => a.date.localeCompare(b.date));
      yield* note({ nights: all.length, windows: windows.join(",") });
      return {
        ...(yield* freshness()),
        windows: windows.map((days) => windowOf(date, days, current, all)),
      };
    })
);
