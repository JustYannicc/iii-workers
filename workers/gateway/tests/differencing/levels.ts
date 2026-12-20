// What an observer learns of one active member's draw from availability levels alone.
//
// Model: the pool's limit is 1 per reset window; levels come from a small closed set, with
// thresholds on the remaining fraction and hysteresis (a level rises only once what remains exceeds
// its threshold by the hysteresis). Exactly one member draws, the observer reads the level every
// minute and knows nobody else is active. Per reset window it reports the level changes seen, the
// bracket on the member's cumulative draw over time, and the information in the changes' timing.

// Remaining fraction: available > 0.5 > limited > 0.2 > scarce > 0 = exhausted.
const THRESHOLDS = [0.5, 0.2, 0];
const HYSTERESIS = 0.05;
const WINDOW_MINUTES = 300;
const POLL_MINUTES = 1;

/** A reproducible sequence: the same seed, the same windows. */
const generator = (start: number) => {
  let seed = start;
  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
};

const levelOf = (remaining: number, previous: number | undefined) => {
  // Falling: the first threshold below what remains. Rising needs it above by the hysteresis.
  let level = THRESHOLDS.findIndex((threshold) => remaining > threshold);
  if (level === -1) {
    level = THRESHOLDS.length;
  }
  if (previous !== undefined && level < previous) {
    const needed = (THRESHOLDS[level] ?? 0) + HYSTERESIS;
    if (remaining <= needed) {
      level = previous;
    }
  }
  return level;
};

/** One member's bursty draw over a window: sessions of 10 to 60 minutes with gaps between. */
const drawOver = (random: () => number) => {
  const draw = Array.from({ length: WINDOW_MINUTES + 1 }, () => 0);
  let minute = 0;
  let total = 0;
  while (minute < WINDOW_MINUTES) {
    const gap = Math.floor(random() * 40);
    const length = 10 + Math.floor(random() * 50);
    // Up to about two limits per window if sustained.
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

const observe = (draw: readonly number[]) => {
  let level: number | undefined;
  let changes = 0;
  const widths: number[] = [];
  let low = 0;
  for (let minute = 0; minute <= WINDOW_MINUTES; minute += POLL_MINUTES) {
    const next = levelOf(1 - (draw[minute] ?? 0), level);
    if (level !== undefined && next !== level) {
      changes += 1;
    }
    level = next;
    // One member's draw only grows in a window: the bracket is [last crossed, next threshold).
    const upperRemaining = level === 0 ? 1 : (THRESHOLDS[level - 1] ?? 0);
    const lowerRemaining =
      level < THRESHOLDS.length ? (THRESHOLDS[level] ?? 0) : 0;
    low = Math.max(low, 1 - upperRemaining);
    widths.push(Math.max(0, 1 - lowerRemaining - low));
  }
  return { changes, widths };
};

export interface LevelsLeak {
  readonly levels: number;
  readonly runs: number;
  readonly meanChanges: number;
  readonly maxChanges: number;
  readonly bracket: {
    readonly median: number;
    readonly p10: number;
    readonly p90: number;
  };
  readonly bitsPerChange: number;
  readonly bitsPerWindow: number;
  readonly exactReadingsPerWindow: number;
}

export const levelsLeak = (runs = 2000): LevelsLeak => {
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
  const bitsPerChange = Math.log2(WINDOW_MINUTES / POLL_MINUTES);
  return {
    bitsPerChange,
    bitsPerWindow: bitsPerChange * maxChanges,
    bracket: { median: quantile(0.5), p10: quantile(0.1), p90: quantile(0.9) },
    exactReadingsPerWindow: WINDOW_MINUTES / 15,
    levels: THRESHOLDS.length + 1,
    maxChanges,
    meanChanges: total / runs,
    runs,
  };
};
