import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import {
  hasSession,
  limit,
  noReset,
  refusal,
  valueAt,
  week as weeklyPeriod,
} from "./claude-inventory.ts";
import type { Counter, Frame, Refusal, Slot } from "./claude-inventory.ts";
import type { EpochRange } from "./history.ts";
import { minute } from "./page-quarters.ts";
import type { ProjectionPeak } from "./projection.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, LONGEST_CARRIED_MS } from "./readings.ts";
import { renewed } from "./subscription-cycle.ts";

// The plan carries a balance on for less than four minutes, and the next capture
// follows in less than two. Estimate the rest of a cycle for no longer than
// both at a known refill or the end of training.
const longestEstimate = LONGEST_CARRIED_MS + DEFAULT_MAX_SAMPLE_GAP_MS;
export const closingDebit = (
  spent: number,
  period: number,
  missing: number
) => {
  if (missing < 0 || missing >= longestEstimate || missing >= period) {
    return;
  }
  return Math.min(
    limit - spent,
    Math.ceil((spent * missing) / (period - missing))
  );
};

export interface Step {
  readonly frame: Frame;
  /** What a limit may still have taken at its end, unlike a measured use. */
  readonly estimated?: boolean;
  readonly debit: Uint16Array;
  readonly at: number;
}

interface Cycle {
  readonly slot: Slot;
  readonly counter: Counter;
  readonly end: number;
  used: number;
}

const keyFor = (slot: Slot) => JSON.stringify(slot.models);

/** An account left out of the readings, and what is known of its plan. */
export interface UnreadPlan {
  readonly models: ReadonlySet<string>;
  /** Its limits as last read. Unset when no reading shows them. */
  readonly limits?: ReadonlySet<string> | undefined;
}

// An unread account without this limit could take any of the work the limit
// holds back. Only the common week is part of every plan.
const sharedWith = (
  { models }: Slot,
  { name }: Counter,
  unread: readonly UnreadPlan[]
) =>
  name === "seven_day" ||
  unread.every(
    (plan) =>
      plan.limits?.has(name) === true || !models.some((m) => plan.models.has(m))
  );

const weekUsage = (
  range: EpochRange,
  enrolledAt: (at: number) => number,
  sessionless: ReadonlySet<string>,
  unread: readonly UnreadPlan[] = []
) => {
  const cycles = new Map<string, Cycle>();
  let burn = 0;
  return {
    add(slot: Slot, counter: Counter, end: number, debit: number) {
      if (counter.name === "seven_day") {
        burn += debit;
      }
      // A peer without a session can take this work, so no sum of sessions
      // bounds it. The minute replay still enforces both accounts' limits.
      if (
        end === noReset ||
        (counter.name === "five_hour" && sessionless.has(keyFor(slot))) ||
        !sharedWith(slot, counter, unread)
      ) {
        return;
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
          // A session dated late can have opened in the week before.
          crossing:
            at - RESET_LEAD_MS < range.from || end > range.to ? key : undefined,
          interval: key,
          enrolled: enrolledAt(
            Math.min(Math.max(at, range.from), range.to - 1)
          ),
          demand: used,
          capacityPerAccount: limit,
        });
      }
      return { burn, peaks: peaks.toSorted((a, b) => a.at - b.at) };
    },
  };
};

const counterValue = (frame: Frame, i: number, j: number, k: number) => {
  const meter = frame.slots[i]?.counters[j];
  if (!meter) {
    throw new RangeError("Missing prior counter");
  }
  return valueAt(frame.values, meter.offset + k);
};

const refills = (last: number, end: number, period: number, observed: number) =>
  last !== noReset &&
  renewed(last, {
    observedAt: observed,
    periodMs: period,
    resetAt: end === noReset ? null : end,
  });

// The opening sample can already include spend. Its first published
// clock tells us whether that spend belongs to the training period.
// The same cycle and cutoff checks below still have to pass.
const openingBalance = (
  frames: readonly Frame[],
  slot: number,
  counter: number,
  period: number,
  start: number,
  remaining: number
) => {
  if (remaining !== limit) {
    for (const frame of frames) {
      const end = counterValue(frame, slot, counter, 3);
      if (end !== noReset) {
        return end - period >= start ? limit : remaining;
      }
    }
  }
  return remaining;
};

const changes = (
  frames: readonly Frame[],
  previous: Frame | undefined,
  frame: Frame,
  start: number,
  totals: Uint32Array,
  undated: Map<number, number>
) => {
  const debit = new Uint16Array(totals.length);
  let index = 0;
  for (const [i, s] of frame.slots.entries()) {
    for (const [j, w] of s.counters.entries()) {
      const end = valueAt(frame.values, w.offset + 3);
      const remaining = valueAt(frame.values, w.offset + 1);
      const observed = valueAt(frame.values, w.offset);
      let opening: number;
      if (previous) {
        const last = counterValue(previous, i, j, 3);
        if (observed < counterValue(previous, i, j, 0)) {
          return refusal.reset;
        }
        const crossed = refills(last, end, w.period, observed);
        if (!crossed && last !== noReset && end !== last) {
          return refusal.reset;
        }
        opening = crossed ? limit : counterValue(previous, i, j, 1);
      } else {
        opening = openingBalance(frames, i, j, w.period, start, remaining);
      }
      if (end === noReset) {
        if (remaining < limit && !undated.has(index)) {
          // After a full balance, only the draw itself can have opened the
          // cycle, so its date may lie late.
          undated.set(
            index,
            previous && opening === limit ? observed + RESET_LEAD_MS : observed
          );
        }
      } else if (undated.size) {
        const firstDraw = undated.get(index);
        if (firstDraw !== undefined && end - w.period > firstDraw) {
          return refusal.reset;
        }
        undated.delete(index);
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

// The next reading can show the refill before the date this one gave.
const refilledBefore = (
  frame: Frame,
  next: Frame,
  slot: number,
  counter: number,
  window: Counter
) => {
  const observed = counterValue(next, slot, counter, 0);
  return refills(
    valueAt(frame.values, window.offset + 3),
    counterValue(next, slot, counter, 3),
    window.period,
    observed
  )
    ? Math.max(frame.at + 1, observed)
    : undefined;
};

const closingEstimate = (
  frame: Frame,
  window: Counter,
  refilledAt: number | undefined,
  through: number,
  cutoff: number,
  readOn: boolean,
  hidden: number
) => {
  const end = valueAt(frame.values, window.offset + 3);
  if (end === noReset) {
    return;
  }
  const boundary = Math.min(end, refilledAt ?? end, cutoff);
  if (boundary > through) {
    return;
  }
  const observed = valueAt(frame.values, window.offset);
  // A date that lies late hides when the cycle opened. The reading before
  // this one did not show it yet.
  const opened = Math.min(end - window.period, observed);
  const began = opened === observed ? observed - minute : opened;
  // Real readings can follow the last one of training. Never estimate there,
  // whichever limit refills. Leaving it out can only lower the bound.
  if (readOn && through === cutoff) {
    return { boundary, end, extra: 0 };
  }
  const spent = limit - valueAt(frame.values, window.offset + 1);
  const unseen =
    observed === boundary - 1
      ? 0
      : closingDebit(spent, boundary - began, boundary - observed);
  if (unseen === undefined) {
    return refusal.reset;
  }
  const extra = Math.min(limit - spent, unseen + (spent > 0 ? hidden : 0));
  return { boundary, end, extra };
};

// A provider that answers in whole percents can hide almost one more of each
// limit in use. A single fraction shows that it doesn't.
const wholePercent = limit / 100;
const hiddenIn = (frames: readonly Frame[], rounded = false) => {
  const hidden = (frames[0]?.slots ?? []).flatMap((slot) =>
    slot.counters.map(() => (rounded ? wholePercent : 0))
  );
  for (const frame of frames) {
    let index = 0;
    for (const slot of frame.slots) {
      for (const w of slot.counters) {
        if (valueAt(frame.values, w.offset + 1) % wholePercent !== 0) {
          hidden[index] = 0;
        }
        index += 1;
      }
    }
  }
  return hidden;
};

// Each account-minute is one load with a component for each *reported*
// ceiling. Fractions of different ceilings cannot be subtracted.
export const measureUsage = (
  frames: readonly Frame[],
  ranges: readonly EpochRange[],
  enrolledAt: (at: number) => number,
  readOn = false,
  unread?: readonly UnreadPlan[],
  /** Count what whole percents can hide, once at the end of each period. */
  rounded?: boolean
) => {
  const [first] = frames;
  const [opening] = ranges;
  const closingRange = ranges.at(-1);
  if (!(first && opening && closingRange)) {
    return refusal.unknown;
  }
  const start = opening.from;
  const cutoff = closingRange.to;
  const sessionless = new Set(
    first.slots.filter((s) => !hasSession(s)).map(keyFor)
  );
  const weeks = ranges.map((r) =>
    weekUsage(r, enrolledAt, sessionless, unread)
  );
  const steps: Step[] = [];
  const size = first.slots.reduce((n, s) => n + s.counters.length, 0);
  const totals = new Uint32Array(size);
  const hidden = hiddenIn(frames, rounded);
  // Count a draw immediately. Only a real clock covering it can place
  // that debit in a cycle. Never let a later week date a closed one.
  const undated = new Map<number, number>();
  let period = 0;
  let previous: Frame | undefined;
  const flush = (frame: Frame) => {
    if (undated.size) {
      return false;
    }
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
    return true;
  };
  const close = (
    frame: Frame,
    through: number,
    next?: Frame
  ): Refusal | undefined => {
    let index = 0;
    let closing: Map<number, Uint16Array> | undefined;
    for (const [i, s] of frame.slots.entries()) {
      for (const [j, w] of s.counters.entries()) {
        const estimate = closingEstimate(
          frame,
          w,
          next && refilledBefore(frame, next, i, j, w),
          through,
          cutoff,
          readOn,
          valueAt(hidden, index)
        );
        if (estimate === undefined) {
          index += 1;
          continue;
        }
        if ("reason" in estimate) {
          return estimate;
        }
        const { boundary, end, extra } = estimate;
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
      steps.push({
        frame: { ...frame, enrolled },
        at,
        debit: tail,
        estimated: true,
      });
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
      const reason = close(previous, frame.at, frame);
      if (reason) {
        return reason;
      }
      if (frame.at >= (ranges[period]?.to ?? cutoff)) {
        if (!flush(previous)) {
          return refusal.reset;
        }
        period += 1;
      }
    }
    const debit = changes(frames, previous, frame, start, totals, undated);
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
  return flush(previous)
    ? { steps, weeks: weeks.map((w) => w.finish()) }
    : refusal.reset;
};
