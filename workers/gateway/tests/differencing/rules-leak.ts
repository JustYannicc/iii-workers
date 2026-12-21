// What an observer learns of one active member's draw from the level the Watch worker publishes,
// by its own rules (its view builder `pageStatus` and window projection, run as they are), in the
// same model as levels.ts: one account with one window of 300 minutes that opens at minute 0 and
// starts full; exactly one member draws, with the same bursty sessions from the same seed; one
// regular capture at every quarter close; the observer reads the level every minute and knows
// nobody else is active.
//
// Per window it reports the level changes seen after the first confirmed level (each window's
// replay starts at unknown and confirms on two agreeing closes), the bracket on the member's
// cumulative draw, and the information in the changes' timing. The bracket at a close is the set
// of cumulative draws, at or above what earlier changes ruled out, for which Watch's projection
// gives the published level (all of them while it is still unknown); it ignores the slack a
// single disagreeing close leaves, so it can only overstate what is learned.
import { projection } from "../../../watch/src/page-quarters.ts";
import { pageStatus } from "../../../watch/src/page-status.ts";
import type { PageReading } from "../../../watch/src/page-status.ts";
import type { Reading } from "../../../watch/src/readings.ts";

/** How a level is published from what Watch reads: Watch's own view builder, unless a test plants a fault. */
export type Publish = (reading: PageReading) => string;

export const watchPublishes: Publish = (reading) =>
  pageStatus(reading).providers[0]?.level ?? "unknown";

const WINDOW_MINUTES = 300;
const CLOSE_MINUTES = 15;
const MINUTE = 60_000;
const LIMIT = 1_000_000;
const GRID = 100;
// A quarter boundary: the window opens here.
const OPENS = Date.UTC(2026, 0, 5, 0, 0);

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

/** The capture at a close, `drawn` being the share of the limit used since the window opened. */
const captureAt = (close: number, drawn: number): Reading => {
  const at = OPENS + close * MINUTE;
  return {
    at,
    regular: true,
    routes: [
      {
        account: "only",
        billing: "quota",
        connected: true,
        healthy: true,
        maxStreams: 4,
        model: "model-a",
        observedAt: at,
        provider: "p",
        streams: 0,
        windows: [
          {
            bucket: "window",
            cadence: "fixed",
            kind: "quota",
            limit: LIMIT,
            observedAt: at,
            periodMs: WINDOW_MINUTES * MINUTE,
            remaining: Math.max(0, Math.round((1 - drawn) * LIMIT)),
            reserved: 0,
            resetAt: OPENS + WINDOW_MINUTES * MINUTE,
            shared: false,
            unit: "tokens",
          },
        ],
      },
    ],
  };
};

/** The draws from `low` up for which Watch's projection gives `level` at `close`: their extent. */
const consistent = (level: string, close: number, low: number) => {
  if (level === "unknown") {
    return { max: 1, min: low };
  }
  const adverse = level === "tight" || level === "exhausted";
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let step = Math.ceil(low * GRID); step <= GRID; step += 1) {
    const drawn = step / GRID;
    const at = OPENS + close * MINUTE;
    if (
      projection("p", captureAt(close, drawn), at, adverse, new Map()) === level
    ) {
      min = Math.min(min, drawn);
      max = Math.max(max, drawn);
    }
  }
  return { max, min };
};

const observe = (draw: readonly number[], publish: Publish) => {
  const history: Reading[] = [];
  let before: string | undefined;
  let changes = 0;
  let low = 0;
  const widths: number[] = [];
  for (
    let close = CLOSE_MINUTES;
    close < WINDOW_MINUTES;
    close += CLOSE_MINUTES
  ) {
    history.push(captureAt(close, draw[close] ?? 0));
    const now = OPENS + close * MINUTE;
    const level = publish({ history, incidents: [], now });
    const changed =
      before !== undefined && before !== "unknown" && level !== before;
    if (changed) {
      changes += 1;
    }
    const seen = consistent(level, close, low);
    if (changed && Number.isFinite(seen.min)) {
      low = Math.max(low, seen.min);
    }
    const width = Number.isFinite(seen.min) ? seen.max - seen.min : 0;
    // Between closes the level holds, so each close's bracket stands for its 15 minutes.
    for (let minute = 0; minute < CLOSE_MINUTES; minute += 1) {
      widths.push(width);
    }
    before = level;
  }
  return { changes, widths };
};

export const rulesLeak = (runs = 2000, publish = watchPublishes) => {
  const random = generator(20_261_220);
  const widths: number[] = [];
  let total = 0;
  let maxChanges = 0;
  for (let run = 0; run < runs; run += 1) {
    const seen = observe(drawOver(random), publish);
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
