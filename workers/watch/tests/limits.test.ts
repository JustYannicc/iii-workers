import assert from "node:assert/strict";

import { test } from "vitest";

import { buildPlan } from "../src/planning.ts";
import {
  day,
  minute,
  provider,
  sample,
  start,
  training,
  week,
} from "./planning-data.ts";

interface Limits {
  readonly secondLimit: number;
  readonly offset: number;
  readonly loads: readonly (readonly [number, number, number])[];
  readonly template?: string;
  readonly reserved?: number;
}

const plan = ({
  secondLimit,
  offset,
  loads,
  template = "none",
  reserved = 0,
}: Limits) => {
  const history = training.history.map(({ at }) => {
    const [slot] = sample(at, 0, 0).routes;
    assert.ok(slot);
    const m = ((at - start) % week) / minute;
    const debits = loads.filter(([time]) => time <= m);
    const total = debits.reduce((sum, [, a, b]) => sum + a + b, 0);
    const routes = ["a", "b"].map((account, i) => {
      const since =
        m - ((m * minute + day - i * offset * minute) % day) / minute;
      const daily = debits.reduce(
        (sum, [time, a, b]) => sum + Number(time >= since) * (i === 0 ? a : b),
        0
      );
      const windows = slot.windows.map((w) =>
        w.periodMs === week
          ? {
              ...w,
              shared: true,
              limit: 1000,
              remaining: 1000 - total,
              reserved: m === 10 ? reserved : 0,
            }
          : {
              ...w,
              bucket: account,
              limit: i === 0 ? 100 : secondLimit,
              remaining: (i === 0 ? 100 : secondLimit) - daily,
              resetAt: at - (m - since) * minute + day,
            }
      );
      return { ...slot, account, windows };
    });
    return { at, routes };
  });
  const prices = training.policy.prices.map((p) => ({
    ...p,
    equivalentAccount: template,
  }));
  const counters = training.counters.map((row) => {
    const m = ((row.bucket - start) % week) / minute;
    const requests = loads
      .filter(([time]) => m <= time && time < m + 15)
      .reduce((n, [, a, b]) => n + Number(a > 0) + Number(b > 0), 0);
    return requests ? { ...row, provider, requests } : row;
  });
  const { projection, breaches } = buildPlan(
    {
      ...training,
      counters,
      history,
      policy: { ...training.policy, reserve: 0.34, prices },
    },
    []
  );
  const row = projection.stages[0]?.providers[0];
  assert.ok(row);
  return { ...row, breach: breaches.has(provider) };
};

test("a clone supplies its own allowance when the limits differ", () => {
  const loads = Array.from(
    { length: 95 },
    (_, i) => [i + 10, 1, Number(i < 45)] as const
  );
  for (const template of ["a", "b"]) {
    const row = plan({ secondLimit: 50, offset: 0, loads, template });
    assert.equal(row.peakGap, 41);
    assert.equal(row.required, template === "a" ? 3 : 4);
    assert.equal(row.breach, true);
  }
});

test.each([4, 5, 6])(
  "only the account that has refilled can cover minute %i",
  (m) => {
    const row = plan({
      secondLimit: 100,
      offset: 5,
      loads: [
        [10, 66, 66],
        [1441, 66, 0],
        [1440 + m, 0, 1],
      ],
    });
    assert.equal(row.peakGap, m < 5 ? 1 : 0);
    assert.equal(row.bindingAt, m < 5 ? start + 5 * minute : null);
    assert.equal(row.required, m < 5 ? null : 2);
    assert.equal(row.breach, m < 5);
  }
);

test("a shared reservation cannot be removed by cloning an account", () => {
  const row = plan({
    secondLimit: 100,
    offset: 0,
    loads: [[10, 61, 0]],
    reserved: 600,
    template: "a",
  });
  assert.equal(row.peakGap, 0);
  assert.equal(row.required, null);
  assert.equal(row.bindingAt, start + 10 * minute);
  assert.match(row.reason ?? "", /Shared quota/u);
});
