import assert from "node:assert/strict";

import { test } from "vitest";

import { gaugeView } from "../src/gauge-projection.ts";
import { buildPlan } from "../src/planning.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { provider, training } from "./planning-data.ts";

const hour = 3_600_000;
const [price] = training.policy.prices;
assert.ok(price);
type Price = typeof price;

const evidence = (prices: readonly Price[], extra = {}): Evidence => ({
  ...training,
  ...extra,
  policy: { ...training.policy, prices },
  history: training.history.map((row) => ({ ...row, regular: true })),
});
const planned = (input: Evidence, added: readonly number[] = []) =>
  buildPlan(input, added).projection.stages;
const dial = (input: Evidence) =>
  gaugeView(prepareCapacity(input, [], true)).providers[0];

const unknown = {
  "older than 36 hours": { ...price, priceAsOf: training.now - 37 * hour },
  "without a date": { ...price, priceAsOf: null },
  "without a subscription amount": { ...price, monthlyUsdPerAccount: null },
  "without a fixed amount": { ...price, fixedMonthlyUsd: null },
};

const cases = Object.entries(unknown);

test.each(cases)("a price %s hides the cost, never the count", (_, row) => {
  const [now, later] = planned(evidence([price]), [4]);
  const [known, more] = [now?.providers[0], later?.providers[0]];
  assert.equal(known?.quality, "ready");
  assert.equal(now?.monthEndUsd, 50);
  assert.equal(more?.monthlyUsd, 25 * (more?.additional ?? 0));
  assert.notEqual(more?.additional ?? 0, 0);
  const stages = planned(evidence([row]), [4]);
  assert.deepEqual(
    stages.map((stage) => stage.providers[0]),
    [
      { ...known, monthlyUsd: null },
      { ...more, monthlyUsd: null },
    ]
  );
  for (const stage of stages) {
    assert.deepEqual(
      [stage.monthEndUsd, stage.annualUsd, stage.incrementalMonthlyUsd],
      [null, null, null]
    );
  }
});

test.each(cases)("a price %s leaves the dial alone", (_, row) => {
  const reading = dial(evidence([price]));
  assert.ok(reading && "sparePercent" in reading);
  assert.deepEqual(dial(evidence([row])), reading);
});

// Without the added account the pool misses its reserve in both weeks.
const breached = (row: Price) => {
  const input = evidence([row]);
  const history = input.history.map((minute) => ({
    ...minute,
    routes: minute.routes.slice(0, 1),
  }));
  return [...buildPlan({ ...input, history }, []).breaches];
};

test("a sustained shortfall still warns when the price is unknown", () => {
  const expected = breached(price);
  assert.deepEqual(expected, [provider]);
  for (const [label, row] of Object.entries(unknown)) {
    assert.deepEqual(breached(row), expected, label);
  }
});

test("one unpriced provider withholds the total of all of them", () => {
  const other = "beta";
  const both = (row: Price): Evidence => {
    const input = evidence([price, { ...row, provider: other }]);
    return {
      ...input,
      history: input.history.map((minute) => ({
        ...minute,
        routes: minute.routes.flatMap((route) => [
          route,
          { ...route, provider: other },
        ]),
      })),
    };
  };
  const [known] = planned(both(price));
  assert.equal(known?.providers.length, 2);
  assert.equal(known.monthEndUsd, 100);
  const [missing] = planned(both(unknown["older than 36 hours"]));
  assert.equal(missing?.monthEndUsd, null);
  assert.deepEqual(
    missing?.providers.map((row) => [row.quality, row.required]),
    known.providers.map((row) => [row.quality, row.required])
  );
});
