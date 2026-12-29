// Why a pool has no number: the first minute the plan refuses, and what was going
// on then. It goes through the plan's own steps.
import { keepApart } from "../../src/apart-accounts.ts";
import { inventory } from "../../src/claude-inventory.ts";
import type { Counter, Frame } from "../../src/claude-inventory.ts";
import { measureUsage } from "../../src/claude-usage.ts";
import { planReadings } from "../../src/plan-readings.ts";
import type { Reading, RouteReading } from "../../src/readings.ts";
import { settleBalances } from "../../src/settled-balances.ts";
import { start } from "../claude-data.ts";
import type { Pool } from "./make.ts";
import { HOUR, MIN, WEEK, WHOLE, item } from "./model.ts";

const hours = (at: number) => ((at - start) / HOUR).toFixed(2);

const stateOf = (r: RouteReading) => {
  if (r.unavailable === true) {
    return `${r.account} not read`;
  }
  return `${r.account} ${r.connected ? "waits" : "away"}`;
};
const minuteRefused = (row: Reading, reason: string) => {
  const odd = row.routes
    .filter(
      (r) => !r.healthy || r.unavailable === true || r.windows.length === 0
    )
    .map(stateOf);
  const who = [...new Set(odd)].join(", ") || "all read";
  return `the minute ${hours(row.at)} h is refused: ${reason} (${who})`;
};

const none = -1;
const valuesOf = (frame: Frame, { offset }: Counter) => ({
  end: item(frame.values, offset + 3),
  left: item(frame.values, offset + 1),
  observed: item(frame.values, offset),
});
type Values = ReturnType<typeof valuesOf>;

const differ = (last: Values, next: Values, period: number) => {
  if (last.end === next.end) {
    return next.left > last.left ? "same date" : undefined;
  }
  const refilled =
    last.end === none ||
    (last.end - MIN <= next.observed &&
      (next.end === none || next.end - period >= last.end - MIN));
  if (refilled) {
    return;
  }
  return next.end === none
    ? "the date is gone"
    : `the date moves by ${next.end - last.end} ms`;
};

// Every two minutes in a row whose balances or dates don't go together.
const oddIn = function* oddIn(frames: readonly Frame[]) {
  for (const [i, frame] of frames.entries()) {
    const before = frames[i - 1];
    if (!before) {
      continue;
    }
    for (const s of frame.slots) {
      for (const c of s.counters) {
        const [last, next] = [valuesOf(before, c), valuesOf(frame, c)];
        const odd = differ(last, next, c.period);
        if (odd !== undefined) {
          yield `${s.account} ${c.name} at ${hours(frame.at)} h, left ${last.left} then ${next.left}, ${odd}`;
        }
      }
    }
  }
};

// Every draw in the last minute of a week whose limit has no date yet.
const openAtClose = function* openAtClose(
  frames: readonly Frame[],
  ends: readonly number[]
) {
  for (const to of ends) {
    const last = frames.findLast((f) => f.at < to);
    for (const s of last?.slots ?? []) {
      for (const c of s.counters) {
        const { end, left } = last ? valuesOf(last, c) : { end: 0, left: 0 };
        if (end === none && left < WHOLE) {
          yield `${s.account} ${c.name} is used without a date in the last minute of a week, left ${left}`;
        }
      }
    }
  }
};

export const whyNone = ({ cfg, history, until }: Pool) => {
  const settled = settleBalances(planReadings(history).rows);
  const { rows } = keepApart(settled.rows);
  const inspect = inventory(item(rows, rows.length - 1));
  if ("reason" in inspect) {
    return `the last minute is refused: ${inspect.reason}`;
  }
  const frames: Frame[] = [];
  for (const row of rows) {
    if (row.at < start || row.at >= until) {
      continue;
    }
    const frame = inspect(row, cfg.people);
    if ("reason" in frame) {
      return minuteRefused(row, frame.reason);
    }
    frames.push(frame);
  }
  const ranges = Array.from({ length: cfg.weeks }, (_, k) => ({
    from: start + k * WEEK,
    to: start + (k + 1) * WEEK,
  }));
  const usage = measureUsage(frames, ranges, () => cfg.people);
  if (!("reason" in usage)) {
    return "every minute and all use is accepted";
  }
  const { reason } = usage;
  const [odd] = oddIn(frames);
  if (odd !== undefined) {
    return `${reason}: ${odd}`;
  }
  const [open] = openAtClose(
    frames,
    ranges.map((r) => r.to)
  );
  return open === undefined
    ? `${reason}: not in two minutes in a row`
    : `WEEK CLOSES, ${reason}: ${open}`;
};
