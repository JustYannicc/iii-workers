import assert from "node:assert/strict";

import { test } from "vitest";

import { growthBreach, projectCapacity } from "../src/projection.ts";
import type { ProjectionProvider } from "../src/projection.ts";
import { makeReplay } from "../src/replay.ts";
import { minute, provider, sample, start } from "./planning-data.ts";

const quota: ProjectionProvider = {
  provider,
  paid: 1,
  healthy: 1,
  monthlyUsdPerAccount: 10,
  fixedMonthlyUsd: 0,
  sharedCapacity: false,
  weeklyCapacityPerAccount: 100,
  periods: [],
  stale: false,
  resetsAmbiguous: false,
  unknownLimit: false,
  blockedWorkUnquantified: false,
};

const capture = (used: number, at = start + minute) => {
  const row = sample(at, used, 0);
  return {
    at,
    routes: row.routes.map((route) => ({
      ...route,
      windows: route.windows.slice(0, 1),
    })),
  };
};

const replayFor = (plan: ProjectionProvider, used = 0) => {
  const replay = makeReplay(
    plan,
    [capture(0, start), capture(used)],
    () => 1,
    "slot"
  );
  assert.ok(replay);
  return replay;
};

const request = {
  provider,
  sharedCapacity: false,
  accountCount: 1,
  headcount: 1,
  weeklyDemand: 0,
  peaks: [],
};

test.each([
  [0.07, 93],
  [0.07000000000000002, 92],
  [0.001, 99],
  [0.34, 66],
  [0.999, 0],
] as const)(
  "minute replay rounds up only fractional holds at %s",
  (reserve, fits) => {
    for (const used of [fits, fits + 1]) {
      const result = replayFor(quota, used)({ ...request, reserve });
      assert.equal(result.feasible, used === fits);
      assert.equal(result.bindingAt, used === fits ? null : start + minute);
    }
  }
);

const planFor = (burn: number, demand: number, sharedCapacity = false) => {
  const paid = sharedCapacity ? 3 : 1;
  return {
    ...quota,
    paid,
    healthy: paid,
    sharedCapacity,
    periods: [1, 2].map((at) => ({
      healthy: paid,
      complete: true,
      enrolled: 1,
      personWeeks: 1,
      burn,
      peaks: [
        {
          at,
          interval: "day",
          window: "tokens",
          enrolled: 1,
          demand,
          capacityPerAccount: 100,
        },
      ],
    })),
  };
};

const inputFor = (plan: ProjectionProvider, reserve = 0.34, enrolled = 1) => ({
  asOf: start,
  enrolled,
  reserve,
  otherMonthlyUsd: 0,
  teamSizes: [],
  providers: [plan],
});

test.each([false, true])(
  "history and replay count a shared limit only once (shared %s)",
  (shared) => {
    for (const [burn, demand] of [
      [66, 66],
      [66.00000000000001, 66],
      [66, 66.00000000000001],
    ] as const) {
      const plan = planFor(burn, demand, shared);
      const input = inputFor(plan);
      const replay = replayFor(plan);
      const [stage] = projectCapacity(input, replay).stages;
      const row = stage?.providers[0];
      const miss = burn > 66 || demand > 66;
      assert.equal(row?.weeklyGap, burn > 66 ? 1e-14 : 0);
      assert.equal(row.peakGap, demand > 66 ? 1e-14 : 0);
      assert.equal(row.bindingAt, demand > 66 ? 1 : null);
      const onMiss = shared ? null : 2;
      assert.equal(row.required, miss ? onMiss : plan.paid);
      assert.equal(
        stage?.annualUsd,
        row.required === null ? null : row.required * 120
      );
      const history = growthBreach(input, provider, replay);
      assert.equal(history?.missedReservePeriods, miss ? 2 : 0);
      assert.equal(history.breach, miss);
    }
  }
);

test("the projected rate stays exact through growth and headcount scaling", () => {
  for (const [burns, personWeeks, enrolled] of [
    [[49, 49], 1.225, 2],
    [[8, 16, 24, 32], 73.5, 147],
    [[16, 32, 48, 64], 147, 147],
  ] as const) {
    const plan = {
      ...quota,
      periods: burns.map((burn) => ({
        complete: true,
        healthy: 1,
        enrolled,
        personWeeks,
        burn,
        peaks: [],
      })),
    };
    const replay = replayFor(plan);
    const input = inputFor(plan, 0.2, enrolled);
    const [stage] = projectCapacity(input, replay).stages;
    assert.equal(stage?.providers[0]?.weeklyGap, 0);
    assert.equal(stage.annualUsd, 120);
    assert.equal(growthBreach(input, provider, replay)?.breach, false);
    const [over] = projectCapacity(
      { ...input, reserve: 0.20000000000000004 },
      replay
    ).stages;
    assert.equal(over?.providers[0]?.weeklyGap, 4e-15);
    assert.equal(over.annualUsd, 240);
  }
});

test("minute replay carries fractional debits across an enrollment change", () => {
  const replay = makeReplay(
    quota,
    [capture(0, start), capture(1), capture(2, start + 2 * minute)],
    (at) => (at < start + 2 * minute ? 200_000_000 : 1)
  );
  assert.ok(replay);
  assert.equal(
    replay({ ...request, reserve: 0.99 }).bindingAt,
    start + 2 * minute
  );
  assert.equal(replay({ ...request, reserve: 0.98 }).feasible, true);
});

test("a scaled peak at the reserve boundary fits before and during replay", () => {
  const base = planFor(0, 7);
  const plan = {
    ...base,
    periods: base.periods.map((period) => ({
      ...period,
      peaks: period.peaks.map((peak) => ({ ...peak, enrolled: 7 })),
    })),
  };
  const input = inputFor(plan, 0.71, 29);
  const replay = replayFor(plan);
  for (const healthy of [0, 1]) {
    const [stage] = projectCapacity(
      { ...input, providers: [{ ...plan, healthy }] },
      replay
    ).stages;
    assert.equal(stage?.providers[0]?.peakGap, healthy ? 0 : 29);
  }
});

test("a remainder can become spendable after the next enrollment change", () => {
  const enrolled = [3, 3, 2, 6];
  for (const last of [9, 10]) {
    const history = [0, 1, 2, last].map((used, i) =>
      capture(used, start + i * minute)
    );
    const replay = makeReplay(
      quota,
      history,
      (at) => enrolled[(at - start) / minute] ?? 0
    );
    assert.ok(replay);
    // One third, one half and seven sixths consume exactly two units.
    assert.equal(replay({ ...request, reserve: 0.98 }).feasible, last === 9);
  }
});
