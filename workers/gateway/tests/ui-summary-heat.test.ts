/* oxlint-disable no-nested-ternary -- the fixture gives three distinct heatmap readings. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { busiestQuietest, heatPeriod } from "../ui/src/pool/summary-heat.ts";

void test("the period says last 8 weeks only for the producer's 8-week window", () => {
  // Midnight on 3 Oct to 28 Nov 14:00 UTC.
  assert.equal(
    heatPeriod({
      from: "2026-10-03T00:00:00.000Z",
      to: "2026-11-28T13:00:00.000Z",
    }),
    "last 8 weeks"
  );
  assert.equal(
    heatPeriod(
      {
        from: "2026-11-02T00:00:00.000Z",
        to: "2026-11-28T13:00:00.000Z",
      },
      "UTC",
      "en-GB"
    ),
    "2 Nov – 28 Nov"
  );
});

const grid =
  (value: (day: number, hour: number) => number | null) =>
  (day: number, hour: number) =>
    value(day, hour);

void test("busiest and quietest name the blocks the cells support", () => {
  const read = grid((day, hour) => {
    if (hour < 6) {
      return 1;
    }
    if (day === 5 && hour >= 6 && hour < 12) {
      return 100;
    }
    if (day === 4 && hour >= 12 && hour < 18) {
      return 95;
    }
    return 40;
  });
  assert.equal(
    busiestQuietest(read),
    "Busiest: Saturday mornings and Friday afternoons. Quietest: early mornings."
  );
});

void test("a quiet set covering only weekdays says weekday", () => {
  const read = grid((day, hour) =>
    hour < 6 && day < 5 ? 0 : day === 6 && hour >= 18 ? 80 : 30
  );
  assert.equal(
    busiestQuietest(read),
    "Busiest: Sunday evenings. Quietest: weekday early mornings."
  );
});

void test("an even week or an empty map makes no claim", () => {
  assert.equal(
    busiestQuietest(grid(() => 50)),
    "Use is about even across the week."
  );
  assert.equal(busiestQuietest(grid(() => null)), null);
  assert.equal(busiestQuietest(grid(() => 0)), null);
});
