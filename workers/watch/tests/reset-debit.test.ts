import assert from "node:assert/strict";

import { test } from "vitest";

import { aggregateHistory } from "../src/history.ts";
import { buildPlan } from "../src/planning.ts";
import {
  day,
  from,
  provider,
  sample,
  start,
  training,
  week,
} from "./planning-data.ts";

const reset = start + week;

const evidence = (delay: number, cached = false) => {
  const history = training.history.map(({ at }) => {
    const time = at === reset ? at + delay : at;
    const spent = time >= reset && time < from;
    const reading = sample(
      time,
      spent ? 25 : 0,
      spent && time < reset + day ? 25 : 0
    );
    if (at !== reset || !cached) {
      return reading;
    }
    return {
      ...reading,
      routes: reading.routes.map((route) => ({
        ...route,
        windows: route.windows.map((window) => ({
          ...window,
          observedAt: reset - 1,
        })),
      })),
    };
  });
  const counters = training.counters.map((row) =>
    row.bucket === reset ? { ...row, requests: 1, provider } : row
  );
  return { ...training, history, counters };
};

const periods = ({ history, counters, roster, policy }: typeof training) =>
  aggregateHistory({
    readings: history,
    now: from,
    enrollment: roster,
    operations: counters,
    providers: policy.prices,
    timezone: policy.zone,
    weekStartsOn: policy.weekStartsOn,
    periodCount: 2,
  }).periods.map((period) => period.providers[provider]);

test.each([0, 1])(
  "a debit observed %i ms after reset belongs to the new week exactly once",
  (delay) => {
    const input = evidence(delay);
    const [before, after] = periods(input);
    assert.equal(before?.burn, 0);
    assert.equal(after?.burn, 25);
    assert.deepEqual(
      after.peaks.map((peak) => peak.demand),
      [25, 25]
    );
    const [current, proposed] = buildPlan(input, [4]).projection.stages;
    assert.equal(current?.providers[0]?.baseline, 12.5);
    assert.equal(current?.providers[0]?.demand, 25);
    assert.equal(proposed?.providers[0]?.peakGap, 10);
    assert.equal(proposed?.providers[0]?.additional, 1);
  }
);

test("a balance observed before the refill cannot establish its opening debit", () => {
  const input = evidence(0, true);
  const [before, after] = periods(input);
  assert.equal(before?.resetsAmbiguous, false);
  assert.equal(after?.resetsAmbiguous, true);
  assert.equal(after.burn, 0);
  assert.equal(
    buildPlan(input, []).projection.stages[0]?.providers[0]?.quality,
    "learning"
  );
});

test("a debit at the current week boundary does not enter a closed week", () => {
  const input = evidence(0);
  const history = [...input.history.slice(0, -1), sample(from, 15, 15)];
  assert.deepEqual(
    periods({ ...input, history }).map((period) => period?.burn),
    [0, 25]
  );
});
