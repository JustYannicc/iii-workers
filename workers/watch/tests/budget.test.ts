import assert from "node:assert/strict";

import { test } from "vitest";

import { alerts, pausedRecoveries } from "../src/alarms.ts";
import { alarmEvidence } from "../src/monitor-plan.ts";
import { buildPlan } from "../src/planning.ts";
import { projectCapacity } from "../src/projection.ts";
import type { ProjectionProvider } from "../src/projection.ts";
import type { Projection } from "../src/report.ts";
import { day, start, training, week } from "./planning-data.ts";

const check = (
  projection: Projection,
  annualLimit: number | null,
  exceeds: boolean
) => {
  const evidence = {
    status: { asOf: training.now, incidents: [], providers: [] },
    projection,
    annualLimit,
    breaches: new Set<string>(),
    failures: new Map<string, boolean>(),
    missing: false,
  };
  const budget = alerts(evidence).find((row) => row.kind === "budget");
  assert.equal(budget !== undefined, exceeds);
  const reply = structuredClone(
    alarmEvidence(projection, evidence.breaches, annualLimit)
  );
  const threaded = alerts({
    ...evidence,
    ...reply,
    breaches: new Set(reply.breaches),
  });
  assert.deepEqual(threaded, alerts(evidence));
  assert.equal(
    pausedRecoveries(evidence).get("pool")?.has("budget") ?? false,
    annualLimit === null || (projection.stages[0]?.annualUsd ?? null) === null
  );
  return budget?.details;
};

test("reserve purchases count at current enrollment and later cohorts cannot page", () => {
  const history = training.history.map((row) => ({
    ...row,
    routes: row.routes.slice(0, 1),
  }));
  const policy = {
    ...training.policy,
    prices: training.policy.prices.map((p) => ({
      ...p,
      monthlyUsdPerAccount: 20.1,
      fixedMonthlyUsd: 0.2,
    })),
  };
  const { projection } = buildPlan({ ...training, history, policy }, [4]);
  const [current, expanded] = projection.stages;
  assert.equal(current?.providers[0]?.additional, 1);
  assert.equal(current?.monthEndUsd, 40.4);
  assert.equal(current?.annualUsd, 484.8);
  assert.equal(expanded?.annualUsd, 726);
  assert.equal(expanded?.incrementalMonthlyUsd, 20.1);
  const noReserve = buildPlan(
    { ...training, history, policy: { ...policy, reserve: 0 } },
    [4]
  ).projection;
  assert.equal(noReserve.stages[0]?.annualUsd, 243.6);
  check(noReserve, 243.6, false);
  check(projection, 484.8, false);
  check(projection, 484.79999999999995, true);
  check(projection, 484.80000000000007, false);
  check(projection, null, false);
});

const subscription: ProjectionProvider = {
  provider: "subscription",
  paid: 2,
  healthy: 2,
  monthlyUsdPerAccount: 20.05,
  fixedMonthlyUsd: 0,
  sharedCapacity: false,
  weeklyCapacityPerAccount: 100,
  stale: false,
  resetsAmbiguous: false,
  unknownLimit: false,
  blockedWorkUnquantified: false,
  periods: [5, 5].map((burn) => ({
    complete: true,
    enrolled: 25,
    personWeeks: 25,
    burn,
    peaks: [],
  })),
};
const meter: ProjectionProvider = {
  ...subscription,
  provider: "meter",
  monthlyUsdPerAccount: 0,
  sharedCapacity: true,
  metered: true,
  weeklyCapacityPerAccount: null,
};
const plan = (
  providers: readonly ProjectionProvider[],
  otherMonthlyUsd: number | null = 0
) =>
  projectCapacity(
    {
      asOf: training.now,
      enrolled: 25,
      teamSizes: [25, 25],
      reserve: 0.2,
      otherMonthlyUsd,
      providers,
    },
    () => ({ feasible: true, weeklyGap: 0, peakGap: 0, bindingAt: null })
  );

test("budget warnings label the annualized run rate even when rounding hides an excess", () => {
  assert.equal(
    check(plan([subscription]), 481.19, true),
    "Annualized run rate of USD 481.20 exceeds the budget of USD 481.19."
  );
  assert.equal(
    check(plan([subscription], 1e-16), 481.2, true),
    "Annualized run rate exceeds the budget before rounding."
  );
});

test("a metered excess over a zero budget does not compare zero to itself", () => {
  assert.equal(
    check(plan([meter]), 0, true),
    "Annualized run rate exceeds the budget before rounding."
  );
});

test("subscription prices and other commitments keep sub-cent overages", () => {
  check(plan([subscription]), 481.2, false);
  check(plan([subscription], 0.000001), 481.2, true);
  const tiny = plan([subscription], 1e-16);
  assert.equal(tiny.stages[0]?.annualUsd, 481.2);
  check(tiny, 481.2, true);
  assert.equal(JSON.stringify(tiny), JSON.stringify(plan([subscription])));
});

test("shared spend annualizes weekly micros once across all keys and cohorts", () => {
  const projection = plan([meter]);
  assert.deepEqual(
    projection.stages.map((s) => s.annualUsd),
    [0.00026, 0.00052, 0.00078]
  );
  assert.deepEqual(
    projection.stages.map((s) => s.incrementalMonthlyUsd),
    [0, 65 / 3_000_000, 65 / 3_000_000]
  );
  check(projection, 0.00026, false);
  check(projection, 0.0002599999999999999, true);
  const uneven = plan([
    { ...meter, periods: meter.periods.map((p) => ({ ...p, burn: 7 })) },
  ]);
  assert.equal(uneven.stages[0]?.annualUsd, 0.000364);
  check(uneven, 0.000364, false);
});

test("mixed fixed and usage costs are independent of provider order", () => {
  const project = { ...meter, fixedMonthlyUsd: 0.2 };
  for (const providers of [
    [subscription, project],
    [project, subscription],
  ]) {
    const projection = plan(providers, 0.1);
    assert.deepEqual(
      projection.stages.map((s) => s.annualUsd),
      [484.80026, 484.80052, 484.80078]
    );
    check(projection, 484.80026, false);
    check(projection, 484.8, true);
  }
});

test("missing metered prices differ from unsupported key pricing", () => {
  const unsupported = "Project spend cannot be priced by key count";
  for (const [sharedCapacity, monthlyUsdPerAccount, reason] of [
    [true, null, "Monthly provider costs are incomplete"],
    [true, 1, unsupported],
    [false, 0, unsupported],
    [false, null, unsupported],
  ] as const) {
    const terms = { ...meter, sharedCapacity, monthlyUsdPerAccount };
    const projection = plan([terms]);
    const [current] = projection.stages;
    assert.equal(current?.providers[0]?.quality, "learning");
    assert.equal(current?.providers[0]?.reason, reason);
    assert.equal(current?.annualUsd, null);
    check(projection, 0, false);
  }
});

test("missing costs and stale readings withhold a budget decision", () => {
  for (const projection of [
    plan([]),
    plan([subscription], null),
    plan([{ ...subscription, fixedMonthlyUsd: null }]),
    plan([{ ...meter, stale: true }]),
    plan([{ ...subscription, monthlyUsdPerAccount: Number.MAX_VALUE }]),
  ]) {
    assert.equal(projection.stages[0]?.annualUsd, null);
    check(projection, 0, false);
  }
});

test("metered prices follow the median increase after four rising weeks", () => {
  const rising = {
    ...meter,
    periods: [1, 3, 4, 7].map((burn) => ({
      complete: true,
      enrolled: 25,
      personWeeks: 25,
      burn,
      peaks: [],
    })),
  };
  const projection = plan([rising]);
  assert.equal(projection.stages[0]?.annualUsd, 0.000468);
  check(projection, 0.000468, false);
  check(projection, 0.0004679999, true);
});

const fraction = (name: string, burn: number) => ({
  ...meter,
  provider: name,
  periods: meter.periods.map((p) => ({ ...p, personWeeks: 3, burn })),
});

test("complementary usage fractions can reach the limit exactly", () => {
  const projection = plan([fraction("first", 1), fraction("second", 2)]);
  assert.equal(projection.stages[0]?.annualUsd, 0.0013);
  check(projection, 0.0013, false);
});

// Seven days with one member and a second member for just the last day
// are eight person-days. A separate debit straddles two completed weeks.
test("metered budgets retain partial weeks and the exact share of a debit", () => {
  for (const split of [false, true]) {
    const change = start + 2 * week - day;
    const roster = split
      ? training.roster
      : {
          since: start,
          intervals: [
            { team: "team", from: start, to: change, enrolled: 1 },
            { team: "team", from: change, to: null, enrolled: 2 },
          ],
        };
    const history = training.history.map((row) => {
      const [route] = row.routes;
      assert.ok(route);
      const at =
        split && Math.abs(row.at - start - week) < day
          ? row.at + 26_400
          : row.at;
      const used = split
        ? 25 * Number(at >= start + week)
        : 8_000_000 * Number(at >= start + week + day);
      const windows = [false, true].flatMap((shared) => {
        const common = {
          shared,
          observedAt: at,
          periodMs: 4 * week,
          resetAt: start + 4 * week,
          limit: 100_000_000,
          reserved: 0,
          cadence: "fixed" as const,
        };
        const bucket = shared ? "project" : "key";
        return [
          {
            ...common,
            bucket,
            kind: "spend" as const,
            unit: "micros",
            remaining: common.limit - used,
          },
          {
            ...common,
            bucket: `${bucket}-rate`,
            kind: "rate" as const,
            unit: "requests",
            remaining: common.limit - Number(used > 0),
          },
        ];
      });
      return {
        at,
        routes: [
          { ...route, observedAt: at, billing: "metered" as const, windows },
        ],
      };
    });
    const prices = training.policy.prices.map((p) => ({
      ...p,
      monthlyUsdPerAccount: 0,
    }));
    // 25 micros * 33600/60000 * 52, or USD 8 * 7/8 * 2 * 52.
    const limit = split ? 0.000728 : 728;
    for (const otherMonthlyUsd of [0, 1e-16]) {
      const policy = { ...training.policy, prices, otherMonthlyUsd };
      const { projection } = buildPlan(
        { ...training, roster, history, policy },
        []
      );
      if (otherMonthlyUsd === 0) {
        assert.equal(projection.stages[0]?.annualUsd, limit);
      }
      check(projection, limit, otherMonthlyUsd > 0);
    }
  }
});
