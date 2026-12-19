import assert from "node:assert/strict";

import { test } from "vitest";

import { buildPlan } from "../src/planning.ts";
import type { Reading, WindowReading } from "../src/readings.ts";
import {
  day,
  duplicate,
  from,
  minute,
  sample,
  start,
  training,
  week,
} from "./planning-data.ts";

const closed = training.history.slice(0, -1).map(({ at }) => sample(at, 0, 0));
const opening = sample(from, 0, 0);
const project = (history: readonly Reading[]) => {
  const now = history.at(-1)?.at ?? from;
  return buildPlan({ ...training, now, history }, [4]);
};
const proposed = (history: readonly Reading[]) => {
  const { projection } = project(history);
  const row = projection.stages[1]?.providers[0];
  assert.ok(row);
  return row;
};
const withheld = (history: readonly Reading[]) => {
  const { projection, breaches } = project(history);
  assert.equal(breaches.size, 0);
  for (const stage of projection.stages) {
    const [row] = stage.providers;
    assert.ok(row);
    assert.equal(row.quality, "learning");
    assert.equal(row.required, null);
    assert.equal(row.baseline, null);
    assert.equal(row.peakGap, null);
    assert.equal(row.demand, null);
  }
};

const adjust = (
  row: Reading,
  change: (w: WindowReading) => WindowReading
): Reading => ({
  ...row,
  routes: row.routes.map((r) => ({ ...r, windows: r.windows.map(change) })),
});

test.each(["route", "window"])(
  "closing %s age is measured at the cutoff",
  (target) => {
    const close = sample(from - minute, 0, 0);
    const aged = (age: number) => {
      const observedAt = from - age;
      const last =
        target === "route"
          ? {
              ...close,
              routes: close.routes.map((r) => ({ ...r, observedAt })),
            }
          : adjust(close, (w) =>
              w.bucket === "weekly" ? { ...w, observedAt } : w
            );
      return [...closed.slice(0, -1), last, opening];
    };
    assert.equal(proposed(aged(119_999)).required, 1);
    withheld(aged(120_000));
    withheld(aged(minute - 1));
  }
);

test("an opening cannot fill a missing close or replace the plan", () => {
  withheld([...closed.slice(0, -1), opening]);
  withheld([...closed, { ...opening, routes: [] }]);
  const more = duplicate(opening);
  assert.equal(proposed([...closed, more]).required, 2);
  withheld([
    ...closed,
    {
      ...more,
      routes: more.routes.map((r) =>
        r.account === "added" ? { ...r, model: "other" } : r
      ),
    },
  ]);
  const later = sample(from + minute, 0, 0);
  withheld([...closed, { ...opening, routes: [] }, later]);
  withheld([
    ...closed,
    {
      ...opening,
      routes: opening.routes.map((r) => ({ ...r, model: "other" })),
    },
    later,
  ]);
});

test("only the debit before the local week boundary changes demand", () => {
  const earlier = proposed([...closed, sample(from - 1, 25, 25), opening]);
  assert.equal(earlier.peakGap, 10);
  assert.equal(earlier.required, 2);
  for (const delay of [0, 1, minute]) {
    const row = proposed([...closed, sample(from + delay, 25, 25)]);
    assert.equal(row.quality, "ready");
    assert.equal(row.baseline, 0);
    assert.equal(row.demand, 0);
    assert.equal(row.peakGap, 0);
    assert.equal(row.required, 1);
  }
});

test.each([0, 1])(
  "the first opening at +%i ms must retain the fixed reset schedule",
  (delay) => {
    const shifted = adjust(sample(from + delay, 0, 0), (w) =>
      w.bucket === "weekly" ? { ...w, resetAt: from + week - minute } : w
    );
    withheld([...closed, shifted]);
    withheld([...closed, shifted, sample(from + minute, 0, 0)]);
  }
);

test.each([
  { end: Date.UTC(2026, 2, 28, 23), hours: 23 },
  { end: Date.UTC(2026, 9, 24, 22), hours: 25 },
])(
  "the calendar reset follows local midnight on a $hours-hour day",
  ({ end, hours }) => {
    const duration = hours * 60 * minute;
    const begin = end - 2 * week;
    const history = closed.map(({ at }) => {
      const time = begin + (at - start);
      return adjust(sample(time, 0, 0), (w) =>
        w.bucket === "short"
          ? {
              ...w,
              cadence: "calendar_day",
              timeZone: "Europe/Berlin",
              resetAt: time - ((time - begin) % day) + day,
            }
          : { ...w, resetAt: time - ((time - begin) % week) + week }
      );
    });
    const current = adjust(sample(end, 0, 0), (w) =>
      w.bucket === "short"
        ? {
            ...w,
            cadence: "calendar_day",
            timeZone: "Europe/Berlin",
            periodMs: duration,
            resetAt: end + duration,
          }
        : { ...w, resetAt: end + week }
    );
    const size = (row: Reading) =>
      buildPlan(
        {
          now: end,
          history: [...history, row],
          policy: {
            ...training.policy,
            weekStartsOn: 0,
            prices: training.policy.prices.map((p) => ({
              ...p,
              priceAsOf: end - minute,
            })),
          },
          roster: {
            since: begin,
            intervals: [{ team: "team", from: begin, to: null, enrolled: 4 }],
          },
          counters: training.counters.map((c) => ({
            ...c,
            bucket: begin + c.bucket - start,
          })),
        },
        [4]
      ).projection.stages[1]?.providers[0]?.required;
    assert.equal(size(current), 1);
    assert.equal(
      size(
        adjust(current, (w) =>
          w.bucket === "short" ? { ...w, resetAt: end + day } : w
        )
      ),
      null
    );
  }
);

// Independent minute rate and weekly token counters may move separately
// after the cutoff. Neither opening charge belongs in the closed replay.
const mixed = (at: number, tokens = 0, requests = 0): Reading => {
  const row = sample(at, tokens, tokens);
  return {
    ...row,
    routes: row.routes.map((r) => ({
      ...r,
      windows: [
        ...r.windows.map((w) => {
          const period = w.bucket === "weekly" ? week : day;
          const next = at - ((at - start) % period) + minute;
          return { ...w, resetAt: next > at ? next : next + period };
        }),
        {
          bucket: "rate",
          cadence: "fixed",
          periodMs: minute,
          resetAt: at - ((at - start) % minute) + minute,
          limit: 100,
          remaining: 100 - requests,
          kind: "rate",
          unit: "requests",
          observedAt: at,
          reserved: 0,
          shared: false,
        },
      ],
    })),
  };
};

test("opening rate and token debits do not need to replay together", () => {
  const past = closed.map((r) => mixed(r.at));
  for (const at of [from, from + 1]) {
    const row = proposed([...past, mixed(at)]);
    assert.equal(row.required, 1);
    assert.deepEqual(proposed([...past, mixed(at, 25)]), row);
    assert.deepEqual(proposed([...past, mixed(at, 0, 1)]), row);
    withheld([
      ...past,
      adjust(mixed(at), (w) =>
        w.bucket === "weekly" ? { ...w, resetAt: from + minute - 1 } : w
      ),
    ]);
  }
});

test("two fixed refills can fall between adjacent captures", () => {
  const past = [...closed.map((r) => mixed(r.at)), mixed(from - 1)];
  const later = mixed(from + minute);
  assert.equal(proposed([...past, later]).required, 1);
  withheld([
    ...past,
    adjust(later, (w) =>
      w.bucket === "rate" ? { ...w, resetAt: from + 2 * minute + 1 } : w
    ),
  ]);
});

test("a later inventory still has to match the plan after a gap", () => {
  const later = sample(from + 2 * minute, 25, 25);
  assert.equal(proposed([...closed, later]).required, 1);
  withheld([
    ...closed,
    adjust(later, (w) => (w.bucket === "short" ? { ...w, limit: 150 } : w)),
  ]);
});

test("a future observation at the opening cannot be repaired by a later poll", () => {
  const early = adjust(opening, (w) => ({ ...w, observedAt: from + 1 }));
  withheld([...closed, early, sample(from + minute, 0, 0)]);
});
