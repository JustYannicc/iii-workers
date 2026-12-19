import assert from "node:assert/strict";

import { test } from "vitest";

import { predictWeek } from "../src/calibration.ts";
import { aggregateHistory } from "../src/history.ts";
import { buildPlan, enrolledAt } from "../src/planning.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import { makeReplay } from "../src/replay.ts";
import {
  day,
  from,
  minute,
  provider,
  sample,
  start,
  training,
  week,
} from "./planning-data.ts";

interface Scenario {
  readonly weekly: boolean;
  readonly daily: boolean;
  /** Each slot's first and second minute debits. */
  readonly loads: readonly (readonly [number, number])[];
  readonly separateModels?: boolean;
  readonly template?: string;
}

const evidence = ({
  weekly,
  daily,
  loads,
  separateModels,
  template = "slot",
}: Scenario) => {
  const history = training.history.map(({ at }) => {
    const elapsed = (at - start) % week;
    const [route] = sample(at, 0, 0).routes;
    assert.ok(route);
    const used = loads.map(
      ([first, second]) =>
        Number(elapsed >= minute) * first +
        Number(elapsed >= 2 * minute) * second
    );
    const total = used.reduce((sum, value) => sum + value, 0);
    const routes = used.map((debit, index) => {
      const account = index === 0 ? "slot" : "second";
      const windows = route.windows.map((w) => {
        const long = w.periodMs === week;
        const shared = long ? weekly : daily;
        const limit = long ? 1000 : 100;
        const amount = shared ? total : debit;
        return {
          ...w,
          shared,
          limit,
          bucket: shared ? w.bucket : w.bucket + account,
          remaining: limit - (long || elapsed < day ? amount : 0),
        };
      });
      return {
        ...route,
        account,
        model: separateModels === true ? account : route.model,
        windows,
      };
    });
    return { at, routes };
  });
  const requests = loads.flat().filter((n) => n > 0).length;
  const counters = training.counters.map((row) =>
    (row.bucket - start) % week === 0 ? { ...row, provider, requests } : row
  );
  const prices = training.policy.prices.map((price) => ({
    ...price,
    equivalentAccount: template,
  }));
  return {
    ...training,
    history,
    counters,
    policy: { ...training.policy, reserve: 0.34, prices },
  };
};

const independentDays = { weekly: true, daily: false };

test("a shared week leaves two independent daily allowances at the exact reserve", () => {
  const { projection, breaches } = buildPlan(
    evidence({
      ...independentDays,
      loads: [
        [66, 0],
        [66, 0],
      ],
      template: "absent",
    }),
    []
  );
  const row = projection.stages[0]?.providers[0];
  assert.equal(row?.peakGap, 0);
  assert.equal(row.required, 2);
  assert.equal(row.bindingAt, null);
  assert.equal(breaches.size, 0);
});

test("one shared daily limit binds even with two independent weekly balances", () => {
  const { projection, breaches } = buildPlan(
    evidence({
      weekly: false,
      daily: true,
      loads: [
        [33, 0],
        [34, 0],
      ],
    }),
    []
  );
  const row = projection.stages[0]?.providers[0];
  assert.equal(row?.peakGap, 1);
  assert.equal(row.weeklyGap, 0);
  assert.equal(row.bindingAt, start);
  assert.equal(row.required, null);
  assert.match(row.reason ?? "", /Shared quota/u);
  assert.equal(breaches.has(provider), true);
});

test("an extra account can supply the short window only for a model it serves", () => {
  for (const template of ["slot", "second"]) {
    const { projection, breaches } = buildPlan(
      evidence({
        ...independentDays,
        loads: [
          [33, 34],
          [0, 0],
        ],
        separateModels: true,
        template,
      }),
      []
    );
    const row = projection.stages[0]?.providers[0];
    assert.equal(row?.peakGap, 1);
    assert.equal(row.required, template === "slot" ? 3 : null);
    assert.equal(breaches.has(provider), true);
  }
});

test("an indivisible load can fail replay even when aggregate capacity fits", () => {
  const { projection, breaches } = buildPlan(
    evidence({
      ...independentDays,
      loads: [
        [67, 0],
        [0, 0],
      ],
    }),
    []
  );
  const row = projection.stages[0]?.providers[0];
  assert.equal(row?.peakGap, 0);
  assert.equal(row.bindingAt, start + minute);
  assert.equal(row.required, null);
  assert.equal(breaches.size, 0);
});

test("each cohort must fit on real slots even after the aggregate gap closes", () => {
  const { projection, breaches } = buildPlan(
    evidence({ ...independentDays, loads: [[40, 0]] }),
    [4, 4]
  );
  assert.deepEqual(
    projection.stages.map((s) => s.providers[0]?.required),
    [1, 2, 3]
  );
  assert.deepEqual(
    projection.stages.map((s) => s.providers[0]?.peakGap),
    [0, 14, 0]
  );
  assert.equal(projection.stages[2]?.providers[0]?.bindingAt, start + minute);
  assert.equal(projection.stages[2]?.incrementalMonthlyUsd, 25);
  assert.equal(breaches.size, 0);
});

test("ordinary history groups matching daily debits before replay", () => {
  for (const weekly of [true, false]) {
    const { history, policy, counters, roster, now } = evidence({
      weekly,
      daily: false,
      loads: [
        [66, 1],
        [66, 0],
      ],
    });
    const readings = history.filter((r) => r.at < from);
    const options = {
      now,
      periodCount: 2,
      providers: policy.prices,
      timezone: policy.zone,
      enrollment: roster,
      operations: counters,
      readings,
    };
    const [closed] = aggregateHistory(options).providers;
    const [inventory] = aggregateHistory({
      ...options,
      readings: history,
    }).providers;
    assert.ok(closed && inventory);
    const quota = { ...inventory, periods: closed.periods };
    const replay = makeReplay(quota, readings, enrolledAt(roster), "slot");
    assert.ok(replay);
    const request = {
      asOf: now,
      enrolled: 4,
      reserve: policy.reserve,
      providers: [quota],
      otherMonthlyUsd: 0,
      teamSizes: [],
    };
    const row = projectCapacity(request, replay).stages[0]?.providers[0];
    assert.equal(row?.peakGap, 1);
    assert.equal(row.required, 3);
    assert.equal(growthBreach(request, provider, replay)?.breach, true);
  }
});

test("offline calibration still requires independent windows", () => {
  const input = evidence({
    ...independentDays,
    loads: [
      [33, 0],
      [34, 0],
    ],
  });
  assert.equal(
    predictWeek(input, provider, from, {
      ...input.policy,
      capturedAt: from - minute,
    }),
    undefined
  );
});
