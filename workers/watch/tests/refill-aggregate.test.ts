import assert from "node:assert/strict";

import { test } from "vitest";

import { planWithHistory as buildPlan } from "../src/planning.ts";
import { historyFor } from "./boundary-data.ts";
import { from, minute, start, week } from "./planning-data.ts";

const mixed = (
  kind: "shared day" | "shared week" | "moving sibling" | "different limits"
) => {
  const weekly = kind === "shared week";
  const moving = kind === "moving sibling";
  const unequal = kind === "different limits";
  const args = [
    weekly ? 720 : 0,
    weekly || moving || unequal,
    !moving,
    kind === "shared day",
  ] as const;
  const cut = weekly ? 10_080 : 1440;
  const times = weekly ? [cut] : [cut, cut + 10_080];
  const events: [number, number, number][] = [];
  for (const at of times) {
    if (weekly) {
      events.push([at - 10, 28, 0]);
    } else {
      const q = kind === "shared day" ? 33 : 66;
      events.push([at - 10, q, 0], [at - 9, 0, q]);
    }
    events.push(moving ? [at, 6, 1] : [at, 3, 3]);
  }
  const data = historyFor(start, 2, events, ...args);
  const [opening] = historyFor(from, 1, [], ...args).history;
  assert.ok(opening);
  const history = [...data.history, opening].map((row) => {
    const m = (row.at - start) / minute;
    const used = times.some((t) => m >= t && m < t + (weekly ? 10_080 : 1440));
    return {
      ...row,
      routes: row.routes.map((r) => ({
        ...r,
        windows: r.windows.map((w) => {
          if (weekly !== (w.periodMs === week)) {
            return w;
          }
          if (unequal) {
            const limit = r.account === "b" ? 120 : 100;
            return {
              ...w,
              limit,
              remaining: limit - (used ? 1 : 100 - w.remaining),
            };
          }
          if (used && (!moving || r.account === "a")) {
            return { ...w, remaining: (weekly ? 1000 : 100) - 2 };
          }
          return w;
        }),
      })),
    };
  });
  const { aggregate, projection, breaches } = buildPlan(
    { ...data, history },
    []
  );
  const [facts] = aggregate.providers;
  const [stage] = projection.stages;
  assert.ok(facts);
  assert.equal(facts.resetsAmbiguous, true);
  assert.equal(stage?.providers[0]?.quality, "learning");
  assert.equal(stage?.providers[0]?.peakGap, null);
  assert.equal(stage?.annualUsd, null);
  assert.equal(breaches.size, 0);
  return facts.periods;
};
test("a shared weekly refill establishes the old burn even if two daily balances moved", () => {
  const periods = mixed("shared week");
  assert.deepEqual(
    periods.map((p) => p.burn),
    [32, 2]
  );
});
test.each(["shared day", "moving sibling", "different limits"] as const)(
  "retain known usage without assigning an earlier load on %s",
  (kind) => {
    const periods = mixed(kind);
    assert.equal(periods.length, 2);
    for (const p of periods) {
      const short = p.peaks.filter(
        (k) => k.capacityPerAccount !== 1000 && k.demand > 0
      );
      assert.deepEqual(
        short.map((k) => k.demand),
        kind === "shared day" ? [70] : [136, 2]
      );
      if (kind === "moving sibling") {
        assert.equal(p.burn, 139);
        const changed = p.boundaries?.find((b) => b.undated.size > 0);
        assert.deepEqual([...(changed?.undated ?? [])], [["b", 1]]);
      }
    }
  }
);
