import assert from "node:assert/strict";

import { test } from "vitest";

import { planWithHistory as buildPlan, enrolledAt } from "../src/planning.ts";
import { makeReplay, observedReplay } from "../src/replay.ts";
import { historyFor } from "./boundary-data.ts";
import { from, minute, provider, start, week } from "./planning-data.ts";

const independent = (
  weekly: boolean,
  reverse: boolean,
  otherModel: boolean
) => {
  const args = [weekly ? 720 : 0, false, weekly, false] as const;
  const data = historyFor(
    start,
    2,
    weekly
      ? [
          [10_070, 28, 0],
          [10_080, 6, 1],
        ]
      : [
          [1430, 66, 0],
          [1431, 0, 66],
          [1440, 6, 1],
          [11_510, 66, 0],
          [11_511, 0, 66],
          [11_520, 6, 1],
        ],
    ...args
  );
  const [opening] = historyFor(from, 1, [], ...args).history;
  assert.ok(opening);
  const history = [...data.history, opening].map((row) => {
    const m = (row.at - start) / minute;
    const routes = row.routes.map((r) => ({
      ...r,
      model: otherModel && r.account === "b" ? "other" : r.model,
      windows: r.windows.map((w) => {
        if (weekly !== (w.periodMs === week)) {
          return w;
        }
        if (weekly && r.account === "b") {
          // B's weekly refill follows A's by five minutes. Its one
          // unit cannot be dated to either reporting week.
          const cycles = Math.floor((m - 5) / 10_080) + 1;
          return {
            ...w,
            resetAt: start + 5 * minute + cycles * week,
            remaining: m >= 10_080 && m < 10_085 ? 999 : 1000,
          };
        }
        const fresh = weekly
          ? m >= 10_080 && m < 20_160
          : m % 10_080 >= 1440 && m % 10_080 < 2880;
        if (fresh && r.account === "a") {
          return { ...w, remaining: weekly ? 998 : 98 };
        }
        return w;
      }),
    }));
    if (!reverse) {
      return { ...row, routes };
    }
    return {
      ...row,
      routes: routes.toReversed().map((route) => {
        const account = route.account === "a" ? "b" : "a";
        return {
          ...route,
          account,
          windows: route.windows.map((w) => ({
            ...w,
            bucket: w.periodMs === week ? `long-${account}` : account,
          })),
        };
      }),
    };
  });
  return { ...data, history };
};
for (const weekly of [false, true]) {
  for (const reverse of [false, true]) {
    test.each([false, true])(
      `independent refill, weekly ${weekly}, B first ${reverse}, different model %s`,
      (otherModel) => {
        const data = independent(weekly, reverse, otherModel);
        const { aggregate, projection, breaches } = buildPlan(data, []);
        const [facts] = aggregate.providers;
        assert.ok(facts);
        assert.deepEqual(
          facts.periods.map((p) => p.burn),
          weekly ? [32, 2] : [139, 139]
        );
        const splits = facts.periods
          .flatMap((p) => p.boundaries ?? [])
          .filter((b) => b.undated.size > 0);
        assert.equal(splits.length, weekly ? 1 : 2);
        for (const split of splits) {
          const account = reverse ? "a" : "b";
          assert.deepEqual(
            [...split.undated],
            [[weekly ? `long-${account}` : account, 1]]
          );
        }
        if (!weekly) {
          for (const period of facts.periods) {
            const day = period.peaks.filter(
              (p) => p.capacityPerAccount === 100 && p.demand > 0
            );
            if (otherModel) {
              assert.ok(
                day.some(
                  (p) => p.demand === 70 && p.models?.includes("base") === true
                )
              );
            } else {
              assert.deepEqual(
                day.map((p) => p.demand),
                [136, 2]
              );
            }
          }
        }
        const closed = data.history.slice(0, -1);
        const enrolled = enrolledAt(data.roster);
        assert.equal(
          observedReplay(closed, provider, enrolled, facts.periods),
          false
        );
        assert.equal(
          makeReplay(facts, closed, enrolled, "a", data.history.at(-1)),
          undefined
        );
        const [stage] = projection.stages;
        assert.equal(stage?.providers[0]?.quality, "learning");
        assert.equal(stage?.providers[0]?.peakGap, null);
        assert.equal(stage?.annualUsd, null);
        assert.equal(breaches.size, 0);
      }
    );
  }
}
