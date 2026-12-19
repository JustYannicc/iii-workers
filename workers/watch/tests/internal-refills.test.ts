import assert from "node:assert/strict";

import { test } from "vitest";

import { planWithHistory as buildPlan, enrolledAt } from "../src/planning.ts";
import { makeReplay, observedReplay } from "../src/replay.ts";
import { historyFor } from "./boundary-data.ts";
import { from, minute, provider, start, week } from "./planning-data.ts";

const scenario = (
  sharedWeek: boolean,
  fresh: number,
  offset: number,
  {
    stagger = false,
    busy = false,
    extra = 0,
    together = false,
    missingFresh = false,
    used = sharedWeek ? 66 : 33,
    halfMinute = false,
    closeSample = false,
    occupiedSibling = false,
    missingInterval = false,
  } = {}
) => {
  const cut = 1440 + offset;
  const args = [offset, sharedWeek, !stagger, !sharedWeek] as const;
  const data = historyFor(
    start,
    2,
    [cut, cut + 10_080].flatMap((time) => [
      [time - 10, used, 0] as const,
      [time - (sharedWeek && !together ? 9 : 10), 0, used] as const,
      [time, 6, 0] as const,
    ]),
    ...args
  );
  const [opening] = historyFor(from, 1, [], ...args).history;
  assert.ok(opening);
  const history = [...data.history, opening].map((source) => {
    const row = halfMinute
      ? {
          ...source,
          routes: source.routes.map((r) => ({
            ...r,
            windows: r.windows.map((w) =>
              w.periodMs !== week && w.resetAt !== null
                ? { ...w, resetAt: w.resetAt - 30_000 }
                : w
            ),
          })),
        }
      : source;
    const m = ((row.at - start) % week) / minute;
    if ((busy || occupiedSibling) && m === cut - 1) {
      return {
        ...row,
        routes: row.routes.map((r) => ({
          ...r,
          streams: busy || r.account === "b" ? r.maxStreams : 0,
        })),
      };
    }
    if (m < cut || m >= cut + 1440) {
      return row;
    }
    return {
      ...row,
      routes: row.routes.map((r) => ({
        ...r,
        windows: r.windows.map((w) =>
          w.bucket === (sharedWeek ? "a" : "short")
            ? { ...w, remaining: 100 - fresh }
            : w
        ),
      })),
    };
  });
  if (closeSample) {
    // A 23:59:30 refill also expires the last regular observation
    // before the forecast cutoff. Observe the new daily balance.
    const last = history.at(-2);
    assert.ok(last);
    const at = from - 15_000;
    history.splice(-1, 0, {
      at,
      routes: last.routes.map((route) => ({
        ...route,
        observedAt: at,
        windows: route.windows.map((w) => {
          if (w.periodMs === week || w.resetAt === null || w.limit === null) {
            return { ...w, observedAt: at };
          }
          return {
            ...w,
            observedAt: at,
            remaining: w.limit,
            resetAt: w.resetAt + 1440 * minute,
          };
        }),
      })),
    });
  }
  const counters = data.counters.map((row) => {
    const m = ((row.bucket - start) % week) / minute;
    let { requests } = row;
    if (m <= cut - 1 && m + 15 > cut - 1 && fresh < 6) {
      requests += 1 + extra;
    }
    if (m <= cut && m + 15 > cut && (!fresh || missingFresh)) {
      requests -= 1;
    }
    return { ...row, requests, provider: requests ? provider : "" };
  });
  if (missingInterval) {
    counters.splice(95, 1);
  }
  const { projection, breaches, aggregate } = buildPlan(
    { ...data, history, counters },
    []
  );
  const [stage] = projection.stages;
  const result = stage?.providers[0];
  assert.ok(result);
  return {
    facts: aggregate.providers[0],
    history,
    roster: data.roster,
    result,
    annual: stage?.annualUsd,
    breach: breaches.has(provider),
  };
};

for (const shared of [true, false]) {
  for (const offset of [0, 5]) {
    test.each([0, 2, 6])(
      `shared week ${shared}, refill at minute ${offset}, %i of six units after`,
      (fresh) => {
        const { result, annual, breach } = scenario(shared, fresh, offset);
        if (shared && fresh < 6) {
          assert.equal(result.quality, "learning");
          assert.equal(result.required, null);
          assert.equal(result.peakGap, null);
          assert.equal(annual, null);
          assert.equal(breach, false);
          return;
        }
        assert.equal(result.peakGap, 6 - fresh);
        assert.equal(result.weeklyGap, 0);
        assert.equal(result.required, fresh === 6 ? 2 : null);
        assert.equal(
          annual,
          result.required === null ? null : result.required * 300
        );
        assert.equal(breach, fresh < 6);
      }
    );
  }
  test.each([{ busy: true }, { used: shared ? 100 : 50 }])(
    `unplaceable pre-refill load, shared week ${shared}, %o`,
    (options) => {
      const { result, annual, breach } = scenario(shared, 2, 0, options);
      assert.equal(result.quality, "learning");
      assert.equal(result.peakGap, null);
      assert.equal(annual, null);
      assert.equal(breach, false);
    }
  );
  test(`fresh usage cannot exceed total, shared week ${shared}`, () => {
    assert.equal(scenario(shared, 7, 0).result.quality, "learning");
  });
}

test.each([0, 5])(
  "more than one possible hidden load at minute %i",
  (offset) => {
    const { result, annual, breach } = scenario(true, 2, offset, { extra: 1 });
    assert.equal(result.quality, "learning");
    assert.equal(annual, null);
    assert.equal(breach, false);
  }
);

test("a later refill on an idle sibling does not obscure the first debit", () => {
  const { result, breach } = scenario(true, 2, 0, { stagger: true });
  assert.equal(result.peakGap, 4);
  assert.equal(result.required, 3);
  assert.equal(breach, true);
});

test.each([
  { used: 64 },
  { used: 64, extra: 1 },
  { used: 64, occupiedSibling: true },
  { together: true },
  { halfMinute: true, missingFresh: true, closeSample: true },
])(
  "terminal counts and stream samples cannot split a shared debit %o",
  (evidence) => {
    const { result, breach, annual } = scenario(true, 2, 0, evidence);
    assert.equal(result.quality, "learning");
    assert.equal(result.required, null);
    assert.equal(result.peakGap, null);
    assert.equal(annual, null);
    assert.equal(breach, false);
  }
);

test.each([
  { extra: -1 },
  { missingFresh: true },
  { halfMinute: true, missingFresh: true, closeSample: true },
  { extra: 4 },
])(
  "independent counters establish the split despite terminal counts %o",
  (evidence) => {
    const { result, breach } = scenario(false, 2, 0, evidence);
    assert.equal(result.peakGap, 4);
    assert.equal(result.quality, "review");
    assert.equal(breach, true);
  }
);
test("an unsealed quarter still withholds sizing", () => {
  const { result, annual, breach } = scenario(false, 2, 0, {
    missingInterval: true,
  });
  assert.equal(result.quality, "learning");
  assert.equal(annual, null);
  assert.equal(breach, false);
});

test.each([true, false])(
  "terminal counts cannot date a continuing sibling’s debit, shared week %s",
  (shared) => {
    const data = historyFor(
      start,
      2,
      [
        [1440, 0, 1],
        [11_520, 0, 1],
      ],
      0,
      shared,
      false,
      false
    );
    const [opening] = historyFor(from, 1, [], 0, shared, false, false).history;
    assert.ok(opening);
    const { projection, breaches } = buildPlan(
      { ...data, history: [...data.history, opening] },
      []
    );
    assert.equal(projection.stages[0]?.providers[0]?.quality, "learning");
    assert.equal(breaches.size, 0);
  }
);

test("a refill after the last observation leaves the closing inventory stale", () => {
  const { result, annual, breach } = scenario(false, 2, 0, {
    halfMinute: true,
  });
  assert.equal(result.quality, "learning");
  assert.equal(annual, null);
  assert.equal(breach, false);
});

test.each([true, false])(
  "occupied streams withhold replay without erasing usage, shared week %s",
  (shared) => {
    const { facts, history, roster, result, annual, breach } = scenario(
      shared,
      2,
      0,
      { busy: true }
    );
    assert.ok(facts);
    const closed = history.slice(0, -1);
    const enrolled = enrolledAt(roster);
    const expected = shared ? 136 : 70;
    assert.equal(facts.periods.length, 2);
    for (const period of facts.periods) {
      assert.equal(period.resetsAmbiguous, true);
      assert.ok(
        period.peaks.some(
          (p) => p.capacityPerAccount === 100 && p.demand === expected
        )
      );
    }
    assert.equal(
      observedReplay(closed, provider, enrolled, facts.periods),
      false
    );
    assert.equal(
      makeReplay(facts, closed, enrolled, "a", history.at(-1)),
      undefined
    );
    assert.equal(result.quality, "learning");
    assert.equal(result.peakGap, null);
    assert.equal(annual, null);
    assert.equal(breach, false);
  }
);
