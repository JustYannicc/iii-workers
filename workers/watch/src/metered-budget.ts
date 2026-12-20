import type { WindowReading } from "./readings.ts";

const minute = 60_000;
const scale = 60n;

interface Usage {
  readonly meter: { readonly window: WindowReading };
  readonly recent: number;
  readonly total: number;
  readonly duration: number;
  readonly recentDuration: number;
}

interface Rate {
  readonly used: bigint;
  readonly duration: bigint;
}

// A reset can shorten a measurement. Compare the unrounded rates before
// requiring the peak for each unit to fit in integer sixtieths.
const rates = (samples: readonly Usage[]) => {
  const peaks = new Map<string, Rate>();
  for (const sample of samples) {
    const { unit } = sample.meter.window;
    for (const [used, duration] of [
      [sample.recent, sample.recentDuration],
      [sample.total, sample.duration],
    ] as const) {
      if (
        !Number.isSafeInteger(used) ||
        !Number.isSafeInteger(duration) ||
        duration <= 0
      ) {
        return;
      }
      const rate = { used: BigInt(used), duration: BigInt(duration) };
      const prior = peaks.get(unit);
      if (!prior || rate.used * prior.duration > prior.used * rate.duration) {
        peaks.set(unit, rate);
      }
    }
  }
  const byUnit = new Map<string, bigint>();
  for (const [unit, peak] of peaks) {
    const numerator = peak.used * BigInt(minute) * scale;
    if (numerator % peak.duration !== 0n) {
      return;
    }
    byUnit.set(unit, numerator / peak.duration);
  }
  return byUnit;
};

interface Counter extends WindowReading {
  readonly limit: number;
  readonly resetAt: number;
}

interface Budget {
  readonly window: Counter;
  readonly demand: bigint;
  readonly capacity: bigint;
  readonly advance: (reset: number, at: number) => number | null;
  remaining: bigint;
  resetAt: number;
}

const binding = (budgets: readonly Budget[]) => {
  let tight: Budget | undefined;
  for (const row of budgets) {
    if (
      row.remaining < row.demand &&
      (!tight || row.remaining * tight.demand < tight.remaining * row.demand)
    ) {
      tight = row;
    }
  }
  return tight;
};

// All aliases draw from these same counters. One complete minute either
// fits every counter or ends the projection before any partial debit.
export const projectBudget = <W extends Counter>(
  samples: readonly Usage[],
  windows: readonly W[],
  now: number,
  horizon: number,
  advance: (window: W, reset: number, at: number) => number | null
) => {
  const costs = rates(samples);
  const budgets: Budget[] = [];
  for (const window of windows) {
    const cost = costs?.get(window.unit);
    if (cost === undefined || cost > BigInt(Number.MAX_SAFE_INTEGER)) {
      return;
    }
    budgets.push({
      window,
      demand: cost,
      capacity: BigInt(window.limit) * scale,
      remaining:
        BigInt(Math.max(0, window.remaining - window.reserved)) * scale,
      resetAt: window.resetAt,
      advance: (reset, at) => advance(window, reset, at),
    });
  }
  const nextResetAt = Math.min(...windows.map((w) => w.resetAt));
  for (let offset = minute; offset <= horizon; offset += minute) {
    const at = now + offset;
    for (const row of budgets) {
      if (row.resetAt <= at) {
        const reset = row.advance(row.resetAt, at);
        if (reset === null || !Number.isSafeInteger(reset) || reset <= at) {
          return;
        }
        row.remaining = row.capacity;
        row.resetAt = reset;
      }
    }
    const tight = binding(budgets);
    if (tight) {
      return {
        status: {
          exhaustionAt: at,
          nextResetAt: tight.resetAt,
          unit: tight.window.unit,
          deficit: Number(tight.demand - tight.remaining) / Number(scale),
        },
        miss: { at, budgets, tight },
      };
    }
    for (const row of budgets) {
      row.remaining -= row.demand;
    }
  }
  return {
    status: { exhaustionAt: null, nextResetAt, deficit: null, unit: null },
    miss: null,
  };
};
