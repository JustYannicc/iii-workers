import assert from "node:assert/strict";

import { test } from "vitest";

import { empty } from "../src/aggregate.ts";
import { quarter } from "../src/contracts.ts";
import type { Interval } from "../src/intervals.ts";
import { usageAnswer, usageWindow } from "../src/period.ts";
import type { Days } from "../src/period.ts";

const day = 96 * quarter;
const zone = "UTC";
const start = Date.UTC(2026, 0, 1);
const setup = (days: Days, age: number) => {
  const window = usageWindow(start + age * day + day / 2, days, zone);
  const rows = new Map<number, Interval>();
  // Even valid seals outside observed history must not create a release.
  for (let bucket = window.from; bucket < window.to; bucket += quarter) {
    const certified = bucket % day === 0;
    rows.set(bucket, {
      certificate: {
        bucket,
        witnessVersion: 1,
        poolSafe: certified,
        teams: [],
      },
      cells: certified
        ? [
            {
              provider: "example",
              model: "basic",
              team: "blue",
              measuredTokens: 303,
              summary: {
                ...empty(),
                attempts: 3,
                requests: 3,
                input: 300,
                output: 3,
              },
            },
          ]
        : [],
    });
  }
  const enrollment = window.ranges.map((range) => ({
    ...range,
    total: range.to <= start ? null : 3,
  }));
  const answer = () =>
    usageAnswer({ days, zone, window, rows, enrollment, breakdown: true });
  return { rows, enrollment, answer, window };
};

test.each([1, 7, 30, 90] as const)(
  "the %i-day windows acquire independent totals and averages",
  (days) => {
    for (const age of new Set([0, 1, days, days + 1, 2 * days])) {
      const { answer } = setup(days, age);
      const { current, previous } = answer();
      for (const [part, count] of [
        [current, Math.min(days, age)],
        [previous, Math.max(0, age - days)],
      ] as const) {
        assert.equal(part.to - part.from, days * day);
        assert.equal(part.state, count === 0 ? "missing" : "complete");
        assert.equal(
          part.pool?.tokens ?? null,
          count === 0 ? null : count * 303
        );
        assert.equal(part.tokensPerPersonPerDay, count === days ? 101 : null);
        assert.deepEqual(part.teams, []);
        if (count === days) {
          assert.ok(!("enrollment" in part));
        } else {
          assert.equal(part.enrollment, count === 0 ? "unobserved" : "partial");
        }
      }
    }
  }
);

test("one person cannot make a young pool's missing or released report change", () => {
  for (const age of [0, 1, 2, 8]) {
    const { rows, answer, window } = setup(7, age);
    const bucket = window.to - day;
    const quiet: Interval = {
      certificate: { bucket, witnessVersion: 1, poolSafe: false, teams: [] },
      cells: [],
    };
    rows.set(bucket, quiet);
    const before = answer();
    rows.set(bucket, {
      ...quiet,
      cells: [
        {
          provider: "example",
          model: "basic",
          team: "blue",
          measuredTokens: 999,
          summary: {
            ...empty(),
            attempts: 1,
            requests: 1,
            input: 999,
            output: 0,
          },
        },
      ],
    });
    assert.deepEqual(answer(), before);
  }
});

test("a null after a recorded zero fails even at the period boundary", () => {
  const { answer, enrollment } = setup(1, 2);
  enrollment[0] = { from: start, to: start + day, total: 0 };
  enrollment[1] = { from: start + day, to: start + 2 * day, total: null };
  assert.throws(answer, /Incomplete enrollment/u);
});
