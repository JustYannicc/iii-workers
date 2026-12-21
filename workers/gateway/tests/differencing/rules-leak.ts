// What an observer learns of one active member's draw from the level the source-owned rules
// publish (level-rules.ts), in the same model as levels.ts: the pool's limit is 1 per reset window
// of 300 minutes, which opens at minute 0; exactly one member draws, with the same bursty sessions
// from the same seed; the observer reads the level every minute and knows nobody else is active.
// The level is evaluated only at quarter closes and changes only when two consecutive closes agree.
//
// Per window it reports the level changes seen, the bracket on the member's cumulative draw, and
// the information in the changes' timing. The bracket at a close is the set of cumulative draws,
// at or above what earlier changes ruled out, for which the rules give the published level; it
// ignores the slack a single disagreeing close leaves, so it can only overstate what is learned.
import { afterClose, windowLevel } from "./level-rules.ts";
import type { Level, Published } from "./level-rules.ts";

const WINDOW_MINUTES = 300;
const CLOSE_MINUTES = 15;
const MINUTE = 60_000;
const GRID = 1000;

/** A reproducible sequence: the same seed, the same windows, as levels.ts. */
const generator = (start: number) => {
  let seed = start;
  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
};

/** One member's bursty draw over a window, as levels.ts draws it. */
const drawOver = (random: () => number) => {
  const draw = Array.from({ length: WINDOW_MINUTES + 1 }, () => 0);
  let minute = 0;
  let total = 0;
  while (minute < WINDOW_MINUTES) {
    const gap = Math.floor(random() * 40);
    const length = 10 + Math.floor(random() * 50);
    const rate = (0.2 + random() * 1.8) / WINDOW_MINUTES;
    for (
      let at = minute;
      at < Math.min(WINDOW_MINUTES, minute + gap);
      at += 1
    ) {
      draw[at + 1] = total;
    }
    minute += gap;
    for (
      let at = minute;
      at < Math.min(WINDOW_MINUTES, minute + length);
      at += 1
    ) {
      total = Math.min(1, total + rate);
      draw[at + 1] = total;
    }
    minute += length;
  }
  return draw;
};

const levelFor = (drawn: number, close: number, previous?: Level) =>
  windowLevel(
    {
      drawn,
      kind: "active",
      remaining: 1 - drawn,
      sinceReset: close * MINUTE,
      toReset: (WINDOW_MINUTES - close) * MINUTE,
    },
    previous
  );

/** The draws from `low` up for which the rules give `level` at `close`: their extent. */
const consistent = (
  level: Level,
  close: number,
  previous: Level | undefined,
  low: number
) => {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let step = Math.ceil(low * GRID); step <= GRID; step += 1) {
    const drawn = step / GRID;
    if (levelFor(drawn, close, previous) === level) {
      min = Math.min(min, drawn);
      max = Math.max(max, drawn);
    }
  }
  return { max, min };
};

const observe = (draw: readonly number[]) => {
  let state: Published | undefined;
  let windowBefore: Level | undefined;
  let changes = 0;
  let low = 0;
  const widths: number[] = [];
  for (
    let close = CLOSE_MINUTES;
    close < WINDOW_MINUTES;
    close += CLOSE_MINUTES
  ) {
    const before = state?.level;
    const candidate = levelFor(draw[close] ?? 0, close, windowBefore);
    windowBefore = candidate;
    state = afterClose(state, candidate);
    const changed = before !== undefined && state.level !== before;
    if (changed) {
      changes += 1;
    }
    const seen = consistent(state.level, close, before, low);
    if (changed && Number.isFinite(seen.min)) {
      low = Math.max(low, seen.min);
    }
    const width = Number.isFinite(seen.min) ? seen.max - seen.min : 0;
    // Between closes the level holds, so each close's bracket stands for its 15 minutes.
    for (let minute = 0; minute < CLOSE_MINUTES; minute += 1) {
      widths.push(width);
    }
  }
  return { changes, widths };
};

export const rulesLeak = (runs = 2000) => {
  const random = generator(20_261_220);
  const widths: number[] = [];
  let total = 0;
  let maxChanges = 0;
  for (let run = 0; run < runs; run += 1) {
    const seen = observe(drawOver(random));
    total += seen.changes;
    maxChanges = Math.max(maxChanges, seen.changes);
    widths.push(...seen.widths);
  }
  const sorted = widths.toSorted((a, b) => a - b);
  const quantile = (p: number) =>
    sorted[Math.floor(p * (sorted.length - 1))] ?? Number.NaN;
  // A change is placed only at a quarter close: one of the window's closes.
  const bitsPerChange = Math.log2(WINDOW_MINUTES / CLOSE_MINUTES - 1);
  return {
    bitsPerChange,
    bitsPerWindow: bitsPerChange * maxChanges,
    bracket: { median: quantile(0.5), p10: quantile(0.1), p90: quantile(0.9) },
    maxChanges,
    meanChanges: total / runs,
    runs,
  };
};
