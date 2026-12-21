import assert from "node:assert/strict";

import { test } from "vitest";

import { inventory, week } from "../src/claude-inventory.ts";
import { measureUsage } from "../src/claude-usage.ts";
import { route, sample, start } from "./claude-data.ts";

test.each([
  [0, 6, 7, 1],
  [10_000, 5, 8, 2],
] as const)(
  "a weekly reset %i ms past local midnight dates its closing estimate before refill",
  (offset, before, after, members) => {
    const midnight = start + week;
    const reset = midnight + offset;
    const enrolledAt = (at: number) => (at < midnight ? 1 : 2);
    const rows = [-90_000, -30_000, 30_000].map((delta, i) => {
      const at = midnight + delta;
      const used = i === 2 ? 7 : 5000 + i * 5;
      return sample(at, [route(at, [0, used], "a", "opus", reset - week)]);
    });
    const [first] = rows;
    assert.ok(first);
    const inspect = inventory(first);
    assert.ok(!("reason" in inspect));
    const frames = rows.map((row) => {
      const frame = inspect(row, enrolledAt(row.at));
      assert.ok(!("reason" in frame));
      return frame;
    });
    const result = measureUsage(
      frames,
      [
        { from: midnight - 90_000, to: midnight },
        { from: midnight, to: midnight + 60_000 },
      ],
      enrolledAt
    );
    assert.ok(!("reason" in result));
    assert.deepEqual(
      result.weeks.map((w) => w.burn),
      [before, after]
    );
    const closing = result.steps.find((s) => s.at === reset - 1);
    assert.equal(closing?.frame.enrolled, members);
    assert.equal(closing?.debit[1], 1);
    const old = result.weeks
      .flatMap((w) => w.peaks)
      .filter((p) => p.cycleEnd === reset);
    assert.equal(
      old.reduce((sum, p) => sum + p.demand, 0),
      6
    );
  }
);
