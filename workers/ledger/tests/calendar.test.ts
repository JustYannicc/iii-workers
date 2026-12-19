import assert from "node:assert/strict";

import { test } from "vitest";

import { calendars } from "../src/calendar.ts";
import { quarter } from "../src/contracts.ts";
import { completeWeeks } from "../src/peaks.ts";

const hour = 4 * quarter;
const day = 24 * hour;
const jumps = [
  { zone: "America/Santiago", cut: Date.UTC(2026, 8, 6, 4) },
  { zone: "America/Havana", cut: Date.UTC(2026, 2, 8, 5) },
];

test.each(jumps)(
  "the first valid hour in $zone does not shift earlier dates",
  ({ zone, cut }) => {
    for (const days of [1, 7, 30, 90]) {
      const ranges = calendars(cut, days, zone);
      assert.equal(ranges.length, days * 2);
      assert.equal(ranges.at(-1)?.to, cut);
      assert.equal(ranges.at(-1)?.from, cut - day);
      assert.equal(ranges.at(-2)?.from, cut - 2 * day);
      for (const [i, range] of ranges.entries()) {
        assert.equal(range.from % quarter, 0);
        assert.ok(range.to > range.from);
        if (i > 0) {
          assert.equal(range.from, ranges[i - 1]?.to);
        }
      }
    }
    assert.deepEqual(calendars(cut + 8 * hour, 1, zone), [
      { from: cut - 2 * day, to: cut - day },
      { from: cut - day, to: cut },
    ]);
    assert.equal(calendars(cut - 1, 1, zone).at(-1)?.to, cut - day);
    assert.deepEqual(calendars(cut + day, 1, zone).at(-1), {
      from: cut,
      to: cut + 23 * hour,
    });
  }
);

test.each(jumps)(
  "Thursday weeks stay fixed across Sunday's missing midnight in $zone",
  ({ zone, cut }) => {
    const end = cut - 3 * day;
    const before = completeWeeks(cut - 1, zone);
    assert.equal(before?.[0]?.from, end - 14 * day);
    assert.equal(before?.at(-1)?.to, end);
    assert.deepEqual(completeWeeks(cut, zone), before);
    assert.deepEqual(completeWeeks(cut + day, zone), before);
    // The next two pairs include the short Sunday.
    const thursday = cut + 4 * day - hour;
    assert.deepEqual(completeWeeks(thursday - 1, zone), before);
    assert.equal(completeWeeks(thursday, zone), undefined);
    assert.equal(completeWeeks(thursday + 7 * day, zone), undefined);
    assert.equal(completeWeeks(thursday + 14 * day, zone)?.[0]?.from, thursday);
  }
);

test("both occurrences of midnight belong to the same long day", () => {
  const zone = "America/Havana";
  const first = Date.UTC(2026, 10, 1, 4);
  for (const now of [first, first + hour, first + 12 * hour]) {
    assert.equal(calendars(now, 1, zone).at(-1)?.to, first);
  }
  assert.deepEqual(calendars(first + 25 * hour, 1, zone).at(-1), {
    from: first,
    to: first + 25 * hour,
  });
});
