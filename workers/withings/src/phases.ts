// The phases of one health pull, in order: sweep what changed, read recent days again whole,
// read the stages of nights. Each spends from the pull's request budget and stops when it is out.
import { Effect } from "effect";

import type { SleepSegment, SleepSummary } from "./answers.ts";
import { GETSUMMARY, SLEEPGET } from "./api.ts";
import { RATE_LIMITED } from "./contracts.ts";
import { caughtUp, nextSweep, partSweep, SWEEPS } from "./cursor.ts";
import type { SweepKind } from "./cursor.ts";
import { sleepOf } from "./mapping.ts";
import { ENDPOINTS, piecesOfNight, readPage, readSegments } from "./reads.ts";
import type { Range } from "./reads.ts";
import type { Run } from "./run.ts";
import { TOKEN_REFUSED } from "./service.ts";
import { addDays, dateOf, midnightOf } from "./time.ts";

// Every zone's day lies within 14 hours of the UTC day.
const ZONE_MARGIN = 14 * 3600;
// Nights read in one go are at most this many days apart, so one summary read finds them.
const QUEUE_SPAN_DAYS = 14;

const TYPE_OF = {
  activity: "daily",
  meas: "sample",
  sleep: "sleep",
  workouts: "workout",
} as const;

/** The last day any zone may be in now. */
const lastDay = (run: Run) => dateOf(run.nowMs + ZONE_MARGIN * 1000);

/** What a sweep asks for: what changed since its watermark, or every day from a backfill date. */
const rangeOf = (run: Run, kind: SweepKind): Range => {
  const sweep = run.sweeps[kind];
  return sweep.from === undefined
    ? { since: sweep.since ?? 0 }
    : {
        end: run.now,
        from: sweep.from,
        start: midnightOf(sweep.from) - ZONE_MARGIN,
        to: lastDay(run),
      };
};

/**
 * One page of one sweep. A page with more records than this pull can still hand in is handed in
 * as far as it fits: the sweep stays on that page (same offset, same watermark) with how many
 * went in, the next pull starts with it and goes on from there, and this pull stops sweeping.
 * False then. Nights are not records yet: they all wait for their stages, whatever fits.
 */
const sweepOnce = (run: Run, kind: SweepKind) =>
  Effect.gen(function* sweeping() {
    const sweep = run.sweeps[kind];
    run.spend(ENDPOINTS[kind]);
    const page = yield* readPage(
      run.account,
      kind,
      rangeOf(run, kind),
      sweep.offset
    );
    run.counted(page);
    const started = sweep.started ?? page.servertime ?? run.now;
    for (const night of page.nights) {
      run.memory.set(night.id, night);
      run.queue.set(night.id, night.date);
    }
    const skip = sweep.skip ?? 0;
    const rest = page.records.slice(skip);
    const room = run.room();
    for (const record of rest.slice(0, room)) {
      run.hand(record);
    }
    if (rest.length > room) {
      run.sweeps[kind] = partSweep(sweep, skip + room, started);
      run.turn = SWEEPS.indexOf(kind);
      return false;
    }
    run.turn = SWEEPS.indexOf(kind) + 1;
    run.sweeps[kind] = nextSweep(sweep, page, started);
    if (caughtUp(run.sweeps[kind])) {
      run.swept.add(kind);
    }
    return true;
  });

/** The sweeps, a page of each in turn, leaving room for a night's stages. */
export const sweep = (run: Run) =>
  Effect.gen(function* sweepingAll() {
    const reserve = Math.min(
      run.config.nightsPerPull + 1,
      Math.floor(run.config.requestsPerPull / 2)
    );
    let fits = true;
    while (fits && run.has(reserve) && run.swept.size < SWEEPS.length) {
      for (const kind of run.order) {
        if (fits && run.has(reserve) && !run.swept.has(kind)) {
          fits = yield* sweepOnce(run, kind);
        }
      }
    }
  });

/** Every page of one kind in a range. Whole when the last page was read. */
const readWhole = (run: Run, kind: SweepKind, range: Range) =>
  Effect.gen(function* readingWhole() {
    const nights: SleepSummary[] = [];
    let offset: number | undefined;
    let whole = false;
    while (!whole && run.has()) {
      run.spend(ENDPOINTS[kind]);
      const page = yield* readPage(run.account, kind, range, offset);
      if (!run.fits(page)) {
        return { nights, whole: false };
      }
      run.keep(page);
      nights.push(...page.nights);
      whole = !page.more || page.offset === undefined;
      ({ offset } = page);
    }
    return { nights, whole };
  });

/** A night with its stages. False when the budget ran out before they were read. */
const stage = (run: Run, night: SleepSummary) =>
  Effect.gen(function* staging() {
    const segments: SleepSegment[] = [];
    for (const piece of piecesOfNight(night)) {
      if (!run.has()) {
        return false;
      }
      run.spend(SLEEPGET);
      const read = yield* readSegments(
        run.account,
        piece.start,
        piece.end
      ).pipe(
        Effect.map((found) => ({ found })),
        // A night Withings does not give stages for is handed in without them, once.
        Effect.catchTag("WithingsRefused", (failure) =>
          failure.status === RATE_LIMITED ||
          TOKEN_REFUSED.includes(String(failure.status))
            ? Effect.fail(failure)
            : Effect.succeed(undefined)
        )
      );
      if (read === undefined) {
        run.nights.refused += 1;
        segments.length = 0;
        break;
      }
      segments.push(...read.found);
    }
    run.hand(sleepOf(night, segments, run.dropped));
    run.queue.delete(night.id);
    run.nights.staged += 1;
    return true;
  });

/**
 * Recent days, read again whole once the sweeps have caught up, each type declared complete
 * when every page of it was read (and, for sleep, every night's stages), so deletions show.
 */
export const rereadRecent = (run: Run) =>
  Effect.gen(function* rereading() {
    if (run.config.recentDays === 0 || run.backlog().length > 0) {
      return;
    }
    const from = addDays(dateOf(run.nowMs), 1 - run.config.recentDays);
    const to = lastDay(run);
    // A day earlier than declared: Withings may date a record a day before the layer does.
    const range: Range = {
      end: run.now,
      from: addDays(from, -1),
      start: midnightOf(from) - ZONE_MARGIN,
      to,
    };
    for (const kind of SWEEPS) {
      const read = yield* readWhole(run, kind, range);
      let { whole } = read;
      for (const night of read.nights) {
        if (!(yield* stage(run, night))) {
          whole = false;
          run.queue.set(night.id, night.date);
        }
      }
      if (whole) {
        run.windows.push({ from, of: TYPE_OF[kind], to });
      }
    }
  });

/** Summaries of waiting nights this pull did not read, by their days. */
const recall = (run: Run, missing: readonly (readonly [number, string])[]) =>
  Effect.gen(function* recalling() {
    const dates = missing.map(([, date]) => date).toSorted();
    const range: Range = {
      end: 0,
      from: dates[0] ?? "",
      start: 0,
      to: dates.at(-1) ?? "",
    };
    let offset: number | undefined;
    let whole = false;
    while (!whole && run.has()) {
      run.spend(GETSUMMARY);
      const page = yield* readPage(run.account, "sleep", range, offset);
      for (const night of page.nights) {
        run.memory.set(night.id, night);
      }
      whole = !page.more || page.offset === undefined;
      ({ offset } = page);
    }
    // Read whole and not there: deleted in Withings, nothing to stage.
    for (const [id] of missing) {
      if (whole && !run.memory.has(id)) {
        run.queue.delete(id);
      }
    }
  });

/** Stages for the nights waiting, newest first, nightsPerPull of them close together. */
export const stageWaiting = (run: Run) =>
  Effect.gen(function* stagingWaiting() {
    const waiting = run.waiting();
    const newest = waiting[0]?.[1];
    if (newest === undefined) {
      return;
    }
    const chosen = waiting
      .filter(([, date]) => date >= addDays(newest, -QUEUE_SPAN_DAYS))
      .slice(0, run.config.nightsPerPull);
    const missing = chosen.filter(([id]) => !run.memory.has(id));
    if (missing.length > 0) {
      yield* recall(run, missing);
    }
    for (const [id] of chosen) {
      const night = run.memory.get(id);
      if (night !== undefined && run.has()) {
        yield* stage(run, night);
      }
    }
  });
