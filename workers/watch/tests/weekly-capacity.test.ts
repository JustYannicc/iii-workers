import assert from "node:assert/strict";

import { test } from "vitest";

import { aggregateHistory } from "../src/history.ts";
import { buildPlan, planSignature } from "../src/planning.ts";
import { growthBreach } from "../src/projection.ts";
import {
  from,
  minute,
  provider,
  sample,
  start,
  training,
  week,
} from "./planning-data.ts";

const evidence = (
  limits: readonly number[],
  usage: readonly number[],
  template: number,
  purchase?: number
) => {
  const charges = new Map<number, number>();
  const history = training.history.map(({ at }) => {
    const [route] = sample(at, 0, 0).routes;
    const window = route?.windows[0];
    assert.ok(route && window);
    const elapsed = ((at - start) % week) / minute;
    const current =
      at === from && purchase !== undefined ? [...limits, purchase] : limits;
    const routes = current.map((limit, i) => {
      const used = usage[i] ?? 0;
      if (elapsed > 30 && elapsed <= 30 + used) {
        const quarter = at - (at % (15 * minute));
        charges.set(quarter, (charges.get(quarter) ?? 0) + 1);
      }
      const debit = Math.max(0, Math.min(used, elapsed - 30));
      return {
        ...route,
        account: `slot-${i}`,
        windows: [
          { ...window, bucket: `week-${i}`, limit, remaining: limit - debit },
        ],
      };
    });
    return { at, routes };
  });
  const counters = training.counters.map((row) => {
    const requests = charges.get(row.bucket);
    return requests === undefined ? row : { ...row, provider, requests };
  });
  const prices = training.policy.prices.map((price) => ({
    ...price,
    equivalentAccount: `slot-${template}`,
  }));
  return {
    ...training,
    history,
    counters,
    policy: { ...training.policy, reserve: 0.34, prices },
  };
};

// A peak may independently establish the same miss. Isolate the weekly
// comparison so a correct peak cannot mask a wrong weekly allowance.
const misses = (data: ReturnType<typeof evidence>) => {
  const [item] = aggregateHistory({
    now: from,
    readings: data.history,
    operations: data.counters,
    enrollment: data.roster,
    providers: data.policy.prices,
    periodCount: 2,
    timezone: data.policy.zone,
    weekStartsOn: data.policy.weekStartsOn,
  }).providers;
  assert.ok(item);
  const periods = item.periods.map((p) => ({ ...p, peaks: [] }));
  const result = growthBreach(
    {
      providers: [{ ...item, periods }],
      asOf: from,
      enrolled: 4,
      reserve: data.policy.reserve,
      teamSizes: [],
      otherMonthlyUsd: 0,
    },
    provider,
    () => ({ feasible: true, weeklyGap: 0, peakGap: 0, bindingAt: null })
  );
  return result?.missedReservePeriods;
};

test.each([
  { limits: [100, 50, 50], usage: [66, 33, 33], gap: 0, count: 3 },
  { limits: [100, 50, 50], usage: [67, 33, 33], gap: 1, count: 4 },
  { limits: [100, 100, 50], usage: [66, 66, 34], gap: 1, count: 4 },
])(
  "weekly supply sums the independent limits for $usage",
  ({ limits, usage, gap, count }) => {
    const data = evidence(limits, usage, 0);
    const { projection, breaches } = buildPlan(data, []);
    const row = projection.stages[0]?.providers[0];
    assert.equal(row?.weeklyGap, gap);
    assert.equal(row.required, count);
    assert.equal(breaches.has(provider), gap > 0);
    assert.equal(misses(data), gap > 0 ? 2 : 0);
  }
);

test("each new account contributes the verified template's allowance", () => {
  for (const template of [0, 1]) {
    const { projection } = buildPlan(
      evidence([100, 50], [100, 50], template),
      []
    );
    const row = projection.stages[0]?.providers[0];
    assert.equal(row?.weeklyGap, 51);
    assert.equal(row.required, template === 0 ? 3 : 4);
  }
});

test("changing only the cutoff cannot erase two weekly misses", () => {
  const data = evidence([100, 50], [80, 40], 0);
  const opening = evidence([100, 50], [80, 40], 0, 100).history.at(-1);
  assert.ok(opening);
  const purchased = {
    ...data,
    history: [...data.history.slice(0, -1), opening],
  };
  for (const input of [data, purchased]) {
    const { projection, breaches } = buildPlan(input, []);
    const row = projection.stages[0]?.providers[0];
    assert.equal(row?.weeklyGap, input === data ? 21 : 0);
    assert.equal(row.required, 3);
    assert.equal(misses(input), 2);
    assert.equal(breaches.has(provider), true);
  }
});

test("cohorts keep the allowance of every previously added account", () => {
  const { projection } = buildPlan(
    evidence([100, 50, 50], [60, 30, 30], 0),
    [4, 4]
  );
  assert.deepEqual(
    projection.stages.map((s) => {
      const [p] = s.providers;
      return [p?.weeklyGap, p?.required, p?.additional, s.annualUsd];
    }),
    [
      [0, 3, 0, 900],
      [108, 5, 2, 1500],
      [96, 7, 2, 2100],
    ]
  );
});

test("an exact weekly tie and a strict shortage can both need minute replay", () => {
  const data = evidence([125, 75], [82, 50], 0);
  for (const reserve of [0.34, 0.3400000000000001]) {
    const result = buildPlan(
      { ...data, policy: { ...data.policy, reserve } },
      []
    );
    const row = result.projection.stages[0]?.providers[0];
    // The two windows hold 43 and 26 whole units. Together they leave
    // 131 for minute replay, even when the weekly comparison fits 132.
    assert.equal(row?.weeklyGap, reserve === 0.34 ? 0 : 2e-14);
    assert.equal(row.required, 3);
    assert.equal(result.breaches.has(provider), reserve > 0.34);
  }
});

test("a template for another model cannot absorb a weekly shortage", () => {
  const data = evidence([100, 50], [85, 20], 1);
  const history = data.history.map((row) => ({
    ...row,
    routes: row.routes.map((route, i) =>
      i === 1 ? { ...route, model: "other" } : route
    ),
  }));
  const result = buildPlan({ ...data, history }, []);
  const row = result.projection.stages[0]?.providers[0];
  assert.equal(row?.weeklyGap, 6);
  assert.equal(row.peakGap, 19);
  assert.equal(row.required, null);
  assert.equal(row.quality, "review");
});

test("one counter reported by two models contributes only once", () => {
  const data = evidence([100, 50, 50], [67, 33, 33], 0);
  const history = data.history.map((row) => ({
    ...row,
    routes: [
      ...row.routes,
      ...row.routes.map((route) => ({ ...route, model: "other" })),
    ],
  }));
  assert.equal(misses({ ...data, history }), 2);
});

test("a renamed balance must still cover the same models as its template", () => {
  const [base] = sample(from, 0, 0).routes;
  assert.ok(base);
  const pair = (account: string, common: boolean) =>
    ["first", "second"].map((model) => ({
      ...base,
      account,
      model,
      windows: base.windows.map((w) => ({
        ...w,
        bucket:
          w.periodMs === week && common
            ? account
            : `${account}-${model}-${w.bucket}`,
      })),
    }));
  for (const common of [false, true]) {
    const template = planSignature(pair("template", common));
    const equivalent = pair("new", common)
      .toReversed()
      .map((r) => ({ ...r, windows: r.windows.toReversed() }));
    assert.equal(planSignature(equivalent), template);
    assert.notEqual(planSignature(pair("new", !common)), template);
  }
});

test("a purchase with one weekly balance cannot replay as two", () => {
  const data = evidence([100, 100, 100], [65, 65, 0], 0);
  const history = data.history.map((row) => {
    const routes = row.routes.map((route, i) => ({
      ...route,
      model: `model-${i}`,
      account: i === 2 ? "idle" : "slot-0",
    }));
    if (row.at === from) {
      routes.push(
        ...routes.slice(0, 2).map((r) => ({
          ...r,
          account: "new",
          windows: r.windows.map((w) => ({ ...w, bucket: "one" })),
        }))
      );
    }
    return { at: row.at, routes };
  });
  const result = buildPlan({ ...data, history }, [4]);
  assert.equal(result.breaches.size, 0);
  for (const stage of result.projection.stages) {
    const [row] = stage.providers;
    assert.equal(row?.quality, "learning");
    assert.equal(row.required, null);
    assert.equal(stage.annualUsd, null);
  }
});
