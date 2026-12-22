import {
  limit,
  refusal,
  valueAt,
  week as weeklyPeriod,
} from "./claude-inventory.ts";
import type { Counter, Frame, Refusal, Slot } from "./claude-inventory.ts";
import type { EpochRange } from "./history.ts";
import type { ProjectionPeak } from "./projection.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";

// Allow one poll plus jitter at a known refill or the end of training.
// Never estimate across a missed collection.
export const closingDebit = (
  spent: number,
  period: number,
  missing: number
) => {
  if (missing < 0 || missing > 65_000 || missing >= period) {
    return;
  }
  return Math.min(
    limit - spent,
    Math.ceil((spent * missing) / (period - missing))
  );
};

export interface Step {
  readonly frame: Frame;
  readonly debit: Uint16Array;
  readonly at: number;
}

interface Cycle {
  readonly slot: Slot;
  readonly counter: Counter;
  readonly end: number;
  used: number;
}

const weekUsage = (range: EpochRange, enrolledAt: (at: number) => number) => {
  const cycles = new Map<string, Cycle>();
  let burn = 0;
  return {
    add(slot: Slot, counter: Counter, end: number, debit: number) {
      if (counter.name === "seven_day") {
        burn += debit;
      }
      const key = JSON.stringify([slot.models, counter.name, end]);
      const prior = cycles.get(key);
      if (prior) {
        prior.used += debit;
      } else {
        cycles.set(key, { slot, counter, end, used: debit });
      }
    },
    finish() {
      const peaks: ProjectionPeak[] = [];
      for (const [key, { slot, counter, end, used }] of cycles) {
        const at = end - counter.period;
        peaks.push({
          window: key,
          weekly: counter.period === weeklyPeriod,
          ...(counter.name === "seven_day_fable" && {
            fableWeek: true as const,
          }),
          at,
          cycleEnd: end,
          models: slot.models,
          shared: false,
          crossing: at < range.from || end > range.to ? key : undefined,
          interval: key,
          enrolled: enrolledAt(Math.max(at, range.from)),
          demand: used,
          capacityPerAccount: limit,
        });
      }
      return { burn, peaks: peaks.toSorted((a, b) => a.at - b.at) };
    },
  };
};

const previousValue = (frame: Frame, i: number, j: number, k: number) => {
  const meter = frame.slots[i]?.counters[j];
  if (!meter) {
    throw new RangeError("Missing prior counter");
  }
  return valueAt(frame.values, meter.offset + k);
};

const changes = (
  previous: Frame | undefined,
  frame: Frame,
  start: number,
  totals: Uint32Array
) => {
  const debit = new Uint16Array(totals.length);
  let index = 0;
  for (const [i, s] of frame.slots.entries()) {
    for (const [j, w] of s.counters.entries()) {
      const end = valueAt(frame.values, w.offset + 3);
      const remaining = valueAt(frame.values, w.offset + 1);
      let opening = end - w.period >= start ? limit : remaining;
      if (previous) {
        const last = previousValue(previous, i, j, 3);
        const crossed = last <= frame.at;
        const observed = valueAt(frame.values, w.offset);
        if (
          end !== (crossed ? last + w.period : last) ||
          observed < previousValue(previous, i, j, 0)
        ) {
          return refusal.reset;
        }
        opening = crossed ? limit : previousValue(previous, i, j, 1);
      }
      if (remaining > opening) {
        return refusal.reset;
      }
      debit[index] = opening - remaining;
      totals[index] = (totals[index] ?? 0) + opening - remaining;
      index += 1;
    }
  }
  return debit;
};

// Each account-minute is one load with a component for each *reported*
// ceiling. Fractions of different ceilings cannot be subtracted.
export const measureUsage = (
  frames: readonly Frame[],
  ranges: readonly EpochRange[],
  enrolledAt: (at: number) => number
) => {
  const [first] = frames;
  const start = ranges[0]?.from;
  const cutoff = ranges.at(-1)?.to;
  if (!first || start === undefined || cutoff === undefined) {
    return refusal.unknown;
  }
  const weeks = ranges.map((r) => weekUsage(r, enrolledAt));
  const steps: Step[] = [];
  const size = first.slots.reduce((n, s) => n + s.counters.length, 0);
  const totals = new Uint32Array(size);
  let period = 0;
  let previous: Frame | undefined;
  const flush = (frame: Frame) => {
    const week = weeks[period];
    if (!week) {
      throw new RangeError("Missing usage week");
    }
    let index = 0;
    for (const slot of frame.slots) {
      for (const w of slot.counters) {
        const debit = totals[index] ?? 0;
        week.add(slot, w, valueAt(frame.values, w.offset + 3), debit);
        index += 1;
      }
    }
    totals.fill(0);
  };
  const close = (frame: Frame, through: number): Refusal | undefined => {
    let index = 0;
    let closing: Map<number, Uint16Array> | undefined;
    for (const s of frame.slots) {
      for (const w of s.counters) {
        const end = valueAt(frame.values, w.offset + 3);
        const boundary = Math.min(end, cutoff);
        if (boundary <= through) {
          // A continuing balance has less than one cycle of exposure
          // at the training cutoff. Its actual refill stays unchanged.
          const observed = valueAt(frame.values, w.offset);
          // An observation at the last included millisecond is complete.
          const extra =
            observed === boundary - 1
              ? 0
              : closingDebit(
                  limit - valueAt(frame.values, w.offset + 1),
                  boundary - (end - w.period),
                  boundary - observed
                );
          if (extra === undefined) {
            return refusal.reset;
          }
          const used = totals[index] ?? 0;
          if (used) {
            weeks[period]?.add(s, w, end, used);
          }
          totals[index] = 0;
          if (extra) {
            // Like replay, date the closing load just before refill. A
            // local week can start between the last poll and that instant.
            const after = boundary > (ranges[period]?.to ?? cutoff);
            weeks[after ? period + 1 : period]?.add(s, w, end, extra);
            closing ??= new Map();
            const tail = closing.get(boundary) ?? new Uint16Array(size);
            tail[index] = extra;
            closing.set(boundary, tail);
          }
        }
        index += 1;
      }
    }
    if (!closing) {
      return undefined;
    }
    for (const [boundary, tail] of [...closing].toSorted(([a], [b]) => a - b)) {
      const at = boundary - 1;
      const enrolled = enrolledAt(at);
      if (!Number.isSafeInteger(enrolled) || enrolled <= 0) {
        return refusal.enrollment;
      }
      steps.push({ frame: { ...frame, enrolled }, at, debit: tail });
    }
    return undefined;
  };
  for (const frame of frames) {
    if (previous) {
      if (
        frame.at <= previous.at ||
        frame.at - previous.at >= DEFAULT_MAX_SAMPLE_GAP_MS
      ) {
        return refusal.stale;
      }
      const reason = close(previous, frame.at);
      if (reason) {
        return reason;
      }
      if (frame.at >= (ranges[period]?.to ?? cutoff)) {
        flush(previous);
        period += 1;
      }
    }
    const debit = changes(previous, frame, start, totals);
    if ("reason" in debit) {
      return debit;
    }
    steps.push({ at: frame.at, frame, debit });
    previous = frame;
  }
  if (
    !previous ||
    period !== weeks.length - 1 ||
    cutoff - previous.at >= DEFAULT_MAX_SAMPLE_GAP_MS
  ) {
    return refusal.stale;
  }
  const reason = close(previous, cutoff);
  if (reason) {
    return reason;
  }
  flush(previous);
  return { steps, weeks: weeks.map((w) => w.finish()) };
};
