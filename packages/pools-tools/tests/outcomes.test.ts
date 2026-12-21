import assert from "node:assert/strict";

import { test } from "vitest";

import { aggregate } from "../src/privacy.ts";
import { releasedWeek } from "../src/report.ts";

const week = "2026-01-05";
const named = { week, connector: "jira", action: "get_issue", count: 2 };
const other = {
  week,
  connector: "unknown",
  action: "unknown",
  count: 2,
  failures: 0,
};

const sample = (
  failures: readonly (number | undefined)[],
  breakdown: boolean
) => {
  const totals = aggregate(week);
  for (const [index, value] of failures.entries()) {
    const caller = String(index);
    totals.add(
      caller,
      value === undefined ? named : { ...named, failures: value },
      "stable"
    );
    if (breakdown) {
      totals.add(caller, other, "stable");
    }
  }
  const result = totals.release();
  assert.ok(result);
  const bytes = JSON.stringify(result);
  assert.deepEqual(releasedWeek(week, bytes), result);
  return { bytes, result };
};

test.each([true, false])(
  "zero, one and two callers on either side of the split are indistinguishable (breakdown %s)",
  (breakdown) => {
    for (const baseline of [0, 2]) {
      const empty = sample([baseline, baseline, baseline], breakdown);
      assert.equal(empty.result.failures, null);
      assert.equal(empty.result.actions.length, breakdown ? 2 : 1);
      if (breakdown) {
        assert.equal(empty.result.actions[0]?.failures, null);
      }
      assert.equal(
        sample([1, baseline, baseline], breakdown).bytes,
        empty.bytes
      );
      assert.equal(sample([1, 1, baseline], breakdown).bytes, empty.bytes);
      const positive = sample([1, 1, 1], breakdown);
      assert.notEqual(positive.bytes, empty.bytes);
      assert.equal(positive.result.failures, 3);
      if (breakdown) {
        assert.equal(positive.result.actions[0]?.failures, 3);
      }
    }
  }
);

test("one missing signal neither vetoes others nor certifies an outcome", () => {
  assert.equal(
    sample([1, 1, 1, undefined], true).bytes,
    sample([1, 1, 1, 0], true).bytes
  );
  assert.equal(
    sample([2, 1, 1, undefined], true).result.actions[0]?.failures,
    null
  );
  assert.equal(
    sample([1, 1, 0, undefined], true).result.actions[0]?.failures,
    null
  );
});

const callers = ["one", "two", "three"];

test.each([other, { ...named, action: "search_issues", failures: 1 }])(
  "adding or removing a rare $action cannot change another action",
  (row) => {
    const observed = (n: number) => {
      const totals = aggregate(week);
      for (const caller of callers) {
        totals.add(caller, { ...named, failures: 1 }, "stable");
      }
      for (const caller of callers.slice(0, n)) {
        totals.add(caller, row, "stable");
      }
      return totals.release();
    };
    const base = observed(0);
    assert.ok(base);
    assert.deepEqual(observed(1), base);
    assert.deepEqual(observed(2), base);
    const full = observed(3);
    assert.ok(full);
    assert.equal(full.count, 12);
    assert.equal(full.recognized, row.connector === "unknown" ? 6 : 12);
    assert.equal(full.failures, row.connector === "unknown" ? 3 : 6);
    assert.deepEqual(full.actions[0], base.actions[0]);
    assert.equal(full.actions.length, 2);
    assert.deepEqual(releasedWeek(week, JSON.stringify(full)), full);
  }
);

test("two callers in each of two snapshots cannot combine to qualify", () => {
  const totals = aggregate(week);
  for (const directory of ["first", "second"]) {
    for (const caller of ["one", "two"]) {
      totals.add(directory + caller, named, directory);
    }
  }
  assert.equal(totals.release(), undefined);
  totals.add("third", named, "first");
  assert.equal(totals.release()?.count, 6);
  totals.add("third", named, "second");
  assert.equal(totals.release()?.count, 12);
});

test("only the first eight directories per action count, with no eviction", () => {
  const totals = aggregate(week);
  for (let i = 0; i < 9; i += 1) {
    totals.add("one", named, String(i));
  }
  for (const caller of ["two", "three"]) {
    totals.add(caller, named, "8");
  }
  assert.equal(totals.release(), undefined);
  for (const caller of callers) {
    totals.add(caller, other, "8");
  }
  for (const caller of ["two", "three"]) {
    totals.add(caller, named, "0");
  }
  const report = totals.release();
  assert.equal(report?.count, 12);
  assert.equal(report.recognized, 6);
  assert.equal(report.failures, null);
});

test("a three-person outcome needs both witnesses in the same snapshot", () => {
  const totals = aggregate(week);
  for (const caller of callers) {
    totals.add(caller, { ...named, failures: 2 }, "all failed");
    totals.add(caller, { ...named, failures: 0 }, "all succeeded");
  }
  assert.equal(totals.release()?.failures, null);
  for (const caller of callers) {
    totals.add(caller, { ...named, failures: 1 }, "mixed");
  }
  assert.equal(totals.release()?.failures, 3);
  assert.equal(totals.release()?.count, 18);
});
