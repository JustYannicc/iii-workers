import assert from "node:assert/strict";

import { test } from "vitest";

import { inventory, refusal, week } from "../src/claude-inventory.ts";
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
        { from: midnight, to: midnight + 30_001 },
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

test("the training cutoff closes a continuing week without reading the next poll", () => {
  const midnight = start + week;
  const origin = start + 120_000;
  const rows = [120_000, 60_000].map((left) => {
    const at = midnight - left;
    const elapsed = (at - origin) / 60_000;
    return sample(at, [
      route(
        at,
        [(elapsed % 300) * 2, Math.floor(elapsed / 2)],
        "a",
        "opus",
        origin
      ),
    ]);
  });
  const [first] = rows;
  assert.ok(first);
  const inspect = inventory(first);
  assert.ok(!("reason" in inspect));
  const frames = rows.map((row) => {
    const frame = inspect(row, 1);
    assert.ok(!("reason" in frame));
    return frame;
  });
  const measured = (to: number) =>
    measureUsage(frames, [{ from: midnight - 120_000, to }], () => 1);
  const result = measured(midnight);
  assert.ok(!("reason" in result));
  assert.equal(result.weeks[0]?.burn, 1);
  const last = result.steps.at(-1);
  assert.ok(last);
  assert.deepEqual([...last.debit], [2, 1]);
  assert.equal(result.steps.at(-1)?.at, midnight - 1);
  assert.deepEqual(
    result.weeks[0]?.peaks.map((p) => p.demand),
    [1, 4]
  );
  // A reading stays current for two minutes, and no longer.
  assert.ok(!("reason" in measured(midnight + 59_999)));
  assert.deepEqual(measured(midnight + 60_000), refusal.stale);
});
