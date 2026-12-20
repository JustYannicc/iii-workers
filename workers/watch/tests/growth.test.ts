import assert from "node:assert/strict";

import { test } from "vitest";

import { alerts } from "../src/alarms.ts";
import { aggregateHistory } from "../src/history.ts";
import { buildPlan } from "../src/planning.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import type { ProjectionInput, ProjectionReplay } from "../src/projection.ts";
import {
  day,
  minute,
  provider,
  sample,
  start,
  training,
  week,
} from "./planning-data.ts";

const capacity: ProjectionReplay = ({
  weeklyDemand,
  accountCount,
  reserve,
}) => {
  const weeklyGap = Math.max(
    0,
    weeklyDemand - accountCount * 100 * (1 - reserve)
  );
  return { feasible: weeklyGap === 0, weeklyGap, peakGap: 0, bindingAt: null };
};

const now = start + 4 * week;
const counters = Array.from({ length: (4 * week) / (15 * minute) }, (_, i) => {
  const active = (i * 15 * minute) % week === day;
  return {
    bucket: start + i * 15 * minute,
    provider: active ? provider : "",
    requests: active ? 1 : 0,
    failures: 0,
    blocked: 0,
    throttles: 0,
  };
});

// Two people for eleven days, then three. Weekly exposure is 14, 17,
// 21 and 21 person-days, including the member who joined midweek.
const evidence = (metered: boolean, change = start + 11 * day) => {
  const roster = {
    since: start,
    intervals: [
      { team: "team", from: start, to: change, enrolled: 2 },
      { team: "team", from: change, to: null, enrolled: 3 },
    ],
  };
  const prices = training.policy.prices.map((p) => ({
    ...p,
    priceAsOf: now - minute,
    monthlyUsdPerAccount: metered ? 0 : 25,
  }));
  const spend = [14, 17, 42, 63];
  const history = Array.from({ length: (4 * week) / minute + 1 }, (_, i) => {
    const at = start + i * minute;
    const [route] = sample(at, 0, 0).routes;
    assert.ok(route);
    if (!metered) {
      const used =
        (at - start) % week >= day
          ? (spend[Math.floor((at - start) / week)] ?? 0)
          : 0;
      return {
        at,
        routes: [
          {
            ...route,
            windows: route.windows
              .slice(0, 1)
              .map((w) => ({ ...w, remaining: 100 - used })),
          },
        ],
      };
    }
    const usage = spend.reduce(
      (total, n, j) => total + (at >= start + j * week + day ? n : 0),
      0
    );
    const windows = [false, true].flatMap((shared) => {
      const bucket = shared ? "project" : "key";
      const common = {
        shared,
        cadence: "fixed" as const,
        observedAt: at,
        periodMs: 5 * week,
        resetAt: start + 5 * week,
        limit: 1_000_000_000,
        reserved: 0,
      };
      return [
        {
          ...common,
          bucket,
          unit: "micros",
          kind: "spend" as const,
          remaining: common.limit - usage * 1_000_000,
        },
        {
          ...common,
          bucket: `${bucket}-rate`,
          unit: "requests",
          kind: "rate" as const,
          remaining: common.limit - usage,
        },
      ];
    });
    return { at, routes: [{ ...route, billing: "metered" as const, windows }] };
  });
  return {
    now,
    roster,
    counters,
    history,
    policy: { ...training.policy, prices },
  };
};

test("a tied spend rate adds no growth or budget warning at the limit", () => {
  const { projection, breaches } = buildPlan(evidence(true), [1]);
  const [current, expanded] = projection.stages;
  assert.equal(current?.providers[0]?.demand, 63_000_000);
  assert.equal(current.annualUsd, 3276);
  assert.equal(current.monthEndUsd, 273);
  assert.equal(expanded?.annualUsd, 4368);
  assert.equal(expanded.incrementalMonthlyUsd, 91);
  for (const annualLimit of [3275.999999, 3276, 4000]) {
    const kinds = alerts({
      projection,
      breaches,
      annualLimit,
      status: { asOf: now, providers: [], incidents: [] },
      failures: new Map(),
      missing: false,
    }).map((a) => a.kind);
    assert.deepEqual(kinds, annualLimit < 3276 ? ["budget"] : []);
  }
});

test.each([0, 1])(
  "quota growth distinguishes a tie from a join delayed by %i ms",
  (delay) => {
    const source = evidence(false, start + 11 * day + delay);
    const { projection, breaches } = buildPlan(source, []);
    const current = projection.stages[0]?.providers[0];
    assert.equal(current?.quality, "ready");
    assert.equal(current.required, delay ? 2 : 1);
    assert.equal(breaches.has(provider), delay === 1);
    const history = aggregateHistory({
      now,
      periodCount: 4,
      readings: source.history,
      enrollment: source.roster,
      operations: counters,
      providers: source.policy.prices,
      timezone: source.policy.zone,
      weekStartsOn: source.policy.weekStartsOn,
    });
    const report = growthBreach(
      {
        asOf: now,
        providers: history.providers,
        enrolled: 3,
        reserve: 0.2,
        otherMonthlyUsd: 0,
        teamSizes: [],
      },
      provider,
      capacity
    );
    assert.equal(report?.increasingPeriods, delay ? 3 : 2);
    assert.equal(report.sustainedGrowth, delay === 1);
    assert.equal(report.breach, delay === 1);
    if (delay) {
      assert.ok(
        current.demand !== null && current.demand > 83 && current.demand < 84
      );
    } else {
      assert.equal(current.demand, 63);
      assert.equal(report.medianPerPersonIncrease, null);
    }
  }
);

const request = (burns: readonly number[]): ProjectionInput => ({
  asOf: now,
  enrolled: 3,
  reserve: 0.2,
  otherMonthlyUsd: 0,
  teamSizes: [],
  providers: [
    {
      provider,
      paid: 1,
      healthy: 1,
      monthlyUsdPerAccount: 25,
      fixedMonthlyUsd: 0,
      sharedCapacity: false,
      weeklyCapacityPerAccount: 100,
      stale: false,
      resetsAmbiguous: false,
      unknownLimit: false,
      blockedWorkUnquantified: false,
      periods: burns.map((burn) => ({
        complete: true,
        enrolled: 3,
        personWeeks: 3,
        burn,
        peaks: [],
      })),
    },
  ],
});

test.each([
  { burns: [12, 24, 24, 60], increases: 2, demand: 60 },
  { burns: [12, 27, 24, 60], increases: 2, demand: 60 },
  { burns: [12, 24, 36, 36], increases: 2, demand: 36 },
  { burns: [12, 21, 51, 72], increases: 3, demand: 93 },
  { burns: [99, 12, 21, 51, 72], increases: 3, demand: 99 },
])(
  "use the busiest rate or one median increase for $burns",
  ({ burns, increases, demand }) => {
    const input = request(burns);
    const observed: number[] = [];
    const replay: ProjectionReplay = (trial) => {
      observed.push(trial.weeklyDemand);
      return capacity(trial);
    };
    const growth = growthBreach(input, provider, replay);
    assert.equal(growth?.increasingPeriods, increases);
    assert.equal(growth.medianPerPersonIncrease, increases === 3 ? 7 : null);
    assert.equal(growth.breach, demand > 80);
    const [stage] = projectCapacity(input, replay).stages;
    assert.equal(stage?.providers[0]?.demand, demand);
    assert.deepEqual(
      observed,
      demand > 80 ? [demand, demand, demand] : [demand, demand]
    );
  }
);

test("a real increase smaller than one step between doubles still counts", () => {
  const input = request([1_000_000_001, 1_000_000_000, 6, 9]);
  const [base] = input.providers;
  assert.ok(base);
  const weeks = [1_000_000_000, 999_999_999, 3, 3];
  const periods = base.periods.map((p, i) => ({
    ...p,
    personWeeks: weeks[i] ?? 3,
  }));
  assert.equal(1_000_000_001 / 1_000_000_000, 1_000_000_000 / 999_999_999);
  const report = growthBreach(
    { ...input, providers: [{ ...base, periods }] },
    provider,
    capacity
  );
  assert.equal(report?.increasingPeriods, 3);
  assert.equal(report.sustainedGrowth, true);
});

const noReplay = () => assert.fail("incomplete evidence cannot replay");

test("an incomplete week interrupts the trend and withholds sizing and cost", () => {
  const input = request([9, 12, 18, 30, 60]);
  const [base] = input.providers;
  assert.ok(base);
  const periods = base.periods.map((p, i) => ({ ...p, complete: i !== 2 }));
  const gap = { ...input, providers: [{ ...base, periods }] };
  const report = growthBreach(gap, provider, noReplay);
  assert.equal(report?.breach, false);
  assert.equal(report.sustainedGrowth, false);
  const [current] = projectCapacity(gap, noReplay).stages;
  assert.equal(current?.providers[0]?.quality, "learning");
  assert.equal(current.annualUsd, null);
});

test("equal weekly rates preserve the existing peak passed to replay", () => {
  const source = evidence(false);
  const cutoff = start + 2 * week;
  const history = source.history.filter((r) => r.at <= cutoff);
  const { projection } = buildPlan(
    { ...training, history, roster: source.roster },
    []
  );
  const [stage] = projection.stages;
  assert.equal(
    stage?.providers[0]?.demand,
    Math.max(14 / 2, 17 / (17 / 7)) * 3
  );
});
