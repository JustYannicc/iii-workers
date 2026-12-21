import assert from "node:assert/strict";

import { test } from "vitest";

import { aggregate } from "../src/privacy.ts";
import { closedWeeks, releasedWeek } from "../src/report.ts";

const week = "2026-03-23";
const row = {
  week,
  connector: "jira",
  action: "get_issue",
  count: 8,
  failures: 2,
};
const unknown = { ...row, connector: "unknown", action: "unknown" };
const start = Date.parse("2026-03-31T00:00:00Z");

test("the same four UTC weeks roll together only after Monday's grace period", () => {
  assert.equal(closedWeeks(start - 1).at(-1), "2026-03-16");
  assert.equal(closedWeeks(start).at(-1), week);
});

test("every form of collector release survives the exact byte check", () => {
  for (const extra of [0, 1, 3]) {
    for (const failures of [undefined, 0, 2, 8]) {
      const sample = aggregate(week);
      for (const caller of ["a", "b", "c"]) {
        sample.add(
          caller,
          failures === undefined
            ? { week, connector: row.connector, action: row.action, count: 8 }
            : { ...row, failures }
        );
      }
      for (const caller of ["a", "b", "c"].slice(0, extra)) {
        sample.add(caller, unknown);
      }
      const release = sample.release();
      assert.ok(release);
      assert.deepEqual(releasedWeek(week, JSON.stringify(release)), release);
    }
  }
});

test("reject unrecognized names, impossible totals, duplicate keys and private fields", () => {
  const action = {
    connector: row.connector,
    action: row.action,
    count: 8,
    failures: 2,
  };
  const release = {
    week,
    count: 8,
    failures: 2,
    recognized: 8,
    actions: [action],
  };
  const text = JSON.stringify(release);
  assert.deepEqual(releasedWeek(week, text), release);
  for (const bad of [
    { ...release, actions: [{ ...action, action: "other" }] },
    { ...release, actions: [{ ...action, sketch: [] }] },
    { ...release, actions: [{ ...action, failures: null }] },
    {
      ...release,
      actions: [action, action],
      count: 16,
      recognized: 16,
      failures: 4,
    },
    { ...release, salt: "private" },
    { ...release, count: null },
    { ...release, failures: 3 },
    { ...release, recognized: 7 },
    { ...release, recognized: null },
  ]) {
    assert.equal(releasedWeek(week, JSON.stringify(bad)), undefined);
  }
  assert.equal(
    releasedWeek(week, text.replace("{", '{"week":"private",')),
    undefined
  );
  assert.equal(releasedWeek(week, `${text} `), undefined);
  for (const invalid of ["2026-03-24", "2026-02-30", "2026-03-2", "bad"]) {
    assert.equal(
      releasedWeek(invalid, JSON.stringify({ ...release, week: invalid })),
      undefined
    );
  }
});

test("wire order is independent of the collector's locale and arrival order", () => {
  const sample = aggregate(week);
  for (const caller of ["a", "b", "c"]) {
    for (const connector of ["gitlab", "github"]) {
      sample.add(caller, { ...row, connector });
    }
  }
  const report = sample.release();
  assert.ok(report);
  assert.deepEqual(
    report.actions.map((item) => item.connector),
    ["github", "gitlab"]
  );
  assert.deepEqual(releasedWeek(week, JSON.stringify(report)), report);
});
