import assert from "node:assert/strict";

import { test } from "vitest";

import { predictWeek } from "../src/calibration.ts";
import { aggregateHistory } from "../src/history.ts";
import { buildPlan } from "../src/planning.ts";
import { historyFor } from "./boundary-data.ts";
import { from, minute, start, week } from "./planning-data.ts";

const cutoff = start + week;
const history = (
  next: number,
  post: number,
  options: {
    at?: number;
    delay?: number;
    before?: number;
    after?: number;
    stale?: boolean;
    continuing?: boolean;
    shared?: boolean;
    first?: number;
  } = {}
) => {
  const {
    at = 10_080,
    delay = 0,
    before = 4,
    after = 8,
    stale = false,
    continuing = false,
    shared = true,
    first = 30,
  } = options;
  const args: [number, boolean, boolean, boolean] = [720, false, true, shared];
  const source = historyFor(
    start,
    2,
    [
      [10_070, first, 0],
      [at, next, 0],
    ],
    ...args
  );
  const [opening] = historyFor(from, 1, [], ...args).history;
  assert.ok(opening);
  const roster = {
    ...source.roster,
    intervals: [
      { team: "team", from: start, to: cutoff, enrolled: before },
      { team: "team", from: cutoff, to: null, enrolled: after },
    ],
  };
  const readings = [...source.history, opening].map((row) => {
    const time = row.at === cutoff ? row.at + delay : row.at;
    const observedAt = row.at === cutoff && stale ? cutoff - 1 : time;
    return {
      at: time,
      routes: row.routes.map((r) => ({
        ...r,
        observedAt: time,
        windows: r.windows.map((w) => {
          if (w.periodMs !== week) {
            return { ...w, observedAt };
          }
          if (continuing) {
            const elapsed = (row.at - start + week - 1440 * minute) % week;
            const used =
              r.account === "a" &&
              row.at >= cutoff - 10 * minute &&
              row.at < cutoff + 1440 * minute
                ? first + (row.at >= cutoff ? next : 0)
                : 0;
            return {
              ...w,
              observedAt,
              remaining: 1000 - used,
              resetAt: row.at + week - elapsed,
            };
          }
          const remaining =
            r.account === "a" &&
            row.at >= cutoff &&
            row.at < from &&
            at === 10_080
              ? 1000 - post
              : w.remaining;
          return { ...w, observedAt, remaining };
        }),
      })),
    };
  });
  const counters = source.counters.map((c) => {
    if (at !== 10_080) {
      return c;
    }
    if (c.bucket === cutoff - 15 * minute && next > post) {
      return { ...c, requests: c.requests + 1 };
    }
    if (c.bucket === cutoff && post === 0) {
      return { ...c, provider: "", requests: 0 };
    }
    return c;
  });
  return { ...source, history: readings, counters, roster };
};
const evaluate = (input: ReturnType<typeof history>) => {
  const { policy, roster, counters, now } = input;
  const { projection, breaches } = buildPlan(input, []);
  const [stage] = projection.stages;
  const row = stage?.providers[0];
  assert.ok(row);
  const periods = aggregateHistory({
    now,
    periodCount: 2,
    providers: policy.prices,
    timezone: policy.zone,
    weekStartsOn: policy.weekStartsOn,
    enrollment: roster,
    operations: counters,
    readings: input.history.slice(0, -1),
  }).providers[0]?.periods;
  return { row, stage, breaches, burns: periods?.map((p) => p.burn) };
};
test.each([5, 6, 7])(
  "a fresh weekly debit of %i also dates the ongoing daily debit",
  (next) => {
    const { row, burns } = evaluate(history(next, next));
    assert.deepEqual(burns, [30, next]);
    assert.equal(row.peakGap, Math.max(0, next - 6));
    assert.equal(row.required, next <= 6 ? 2 : null);
  }
);
test.each([
  [10_079, 0, 6],
  [10_080, 1, 0],
  [10_081, 0, 0],
  [10_090, 0, 0],
])(
  "readings at minute %i plus %i ms use the evidenced side of refill",
  (at, delay, gap) => {
    assert.equal(evaluate(history(6, 6, { at, delay })).row.peakGap, gap);
  }
);
test.each([0, 2])(
  "a weekly refill reveals %i new units but cannot place the old aggregate",
  (post) => {
    const { row, burns, stage, breaches } = evaluate(history(6, post));
    assert.deepEqual(burns, [36 - post, post]);
    assert.equal(row.quality, "learning");
    assert.equal(row.peakGap, null);
    assert.equal(row.demand, null);
    assert.equal(row.required, null);
    assert.equal(stage.annualUsd, null);
    assert.equal(breaches.size, 0);
  }
);

test("an independent ongoing balance dates the old portion before the weekly refill", () => {
  const { row, burns } = evaluate(history(6, 2, { first: 28, shared: false }));
  assert.deepEqual(burns, [32, 2]);
  assert.equal(row.peakGap, 0);
  assert.equal(row.required, 2);
});
test("unchanged enrollment keeps the same aggregate demand", () => {
  const { row, burns } = evaluate(history(6, 6, { after: 4 }));
  assert.deepEqual(burns, [30, 6]);
  assert.equal(row.peakGap, 0);
  assert.equal(row.required, 2);
});
test.each([
  ["unobserved refill", history(6, 6, { continuing: true })],
  ["larger new debit", history(6, 7)],
  ["stale evidence", history(6, 6, { stale: true })],
] as const)("withhold a split on %s", (_, input) => {
  const { row, stage, breaches } = evaluate(input);
  assert.equal(row.quality, "learning");
  assert.equal(row.required, null);
  assert.equal(stage.annualUsd, null);
  assert.equal(breaches.size, 0);
});

test("a fresh debit needs a matching drop on the continuing balance", () => {
  const { row } = evaluate(history(0, 6));
  assert.equal(row.quality, "learning");
  assert.equal(row.required, null);
});

test("a shared weekly refill can date independent daily usage", () => {
  const source = history(6, 2, { first: 28, shared: false });
  const readings = source.history.map((r) => ({
    ...r,
    routes: r.routes.map((route) => ({
      ...route,
      windows: route.windows.map((w) => {
        if (w.periodMs !== week) {
          return w;
        }
        const first = r.routes[0]?.windows[0];
        assert.ok(first);
        return { ...first, shared: true, bucket: "common" };
      }),
    })),
  }));
  const { row, burns } = evaluate({ ...source, history: readings });
  assert.deepEqual(burns, [32, 2]);
  assert.equal(row.peakGap, 0);
  assert.equal(row.required, 2);
});

test("an extra request can hide simultaneous work on two independent accounts", () => {
  const source = history(6, 2, { first: 28 });
  const counters = source.counters.map((c) =>
    c.bucket === cutoff - 15 * minute ? { ...c, requests: 3 } : c
  );
  const readings = source.history.map((r) => ({
    ...r,
    routes: r.routes.map((route) => ({ ...route, maxStreams: 1 })),
  }));
  const { row, burns, stage } = evaluate({
    ...source,
    history: readings,
    counters,
  });
  assert.deepEqual(burns, [32, 2]);
  assert.equal(row.quality, "learning");
  assert.equal(row.required, null);
  assert.equal(stage.annualUsd, null);
});

test.each([7, 2])(
  "a fresh daily debit of %i cannot be omitted from its shared weekly total",
  (a) => {
    const input = historyFor(
      start,
      2,
      [
        [10_070, 0, 30],
        [10_080, a, 6],
      ],
      0,
      true,
      false,
      false
    );
    const [opening] = historyFor(from, 1, [], 0, true, false, false).history;
    assert.ok(opening);
    const source = history(6, 6);
    const readings = [...input.history, opening].map((row) => {
      if (row.at < cutoff || row.at >= from) {
        return row;
      }
      return {
        ...row,
        routes: row.routes.map((route) => ({
          ...route,
          windows: route.windows.map((w) =>
            w.periodMs === week ? { ...w, remaining: 994 } : w
          ),
        })),
      };
    });
    const counters = input.counters.map((c) =>
      c.bucket === cutoff - 15 * minute ? { ...c, requests: 2 } : c
    );
    const { row, stage } = evaluate({ ...source, history: readings, counters });
    assert.equal(row.quality, "learning");
    assert.equal(stage.annualUsd, null);
  }
);

test("offline calibration must fit the last pre-refill work on the observed inventory", () => {
  const source = history(6, 2, { first: 0, after: 4, shared: false });
  const readings = source.history
    .filter((r) => r.at < from)
    .map((r) => ({
      ...r,
      routes: r.routes.slice(0, 1).map((route) => ({
        ...route,
        streams: r.at === cutoff - minute ? route.maxStreams : 0,
      })),
    }));
  const counters = source.counters.map((c) =>
    c.bucket === cutoff - 15 * minute
      ? { ...c, provider: "alpha", requests: 1 }
      : c
  );
  const sample = { ...source, history: readings, counters };
  const forecast = predictWeek(sample, "alpha", from, {
    ...source.policy,
    capturedAt: from - minute,
  });
  assert.equal(forecast, undefined);
});
