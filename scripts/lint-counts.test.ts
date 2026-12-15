import assert from "node:assert/strict";

import { test } from "vitest";

import {
  adopt,
  compare,
  countFindings,
  move,
  within,
} from "./lint-counts-core.ts";
import type { Counts, Finding } from "./lint-counts-core.ts";

const counts = (entries: Record<string, Record<string, number>>): Counts =>
  new Map(
    Object.entries(entries).map(([rule, files]) => [
      rule,
      new Map(Object.entries(files)),
    ])
  );

const plain = (value: Counts) =>
  Object.fromEntries(
    [...value].map(([rule, files]) => [rule, Object.fromEntries(files)])
  );

const at = (rule: string, file: string, ...lines: number[]): Finding[] =>
  lines.map((line) => ({ file, line, rule }));

const TYPEOF = "anti-slop/no-runtime-typeof";

test("a file with as many findings as counted passes", () => {
  const { problems } = compare(
    counts({ [TYPEOF]: { "a.ts": 2 } }),
    at(TYPEOF, "a.ts", 3, 9)
  );
  assert.deepEqual(problems, []);
});

test("a new finding in a counted file fails with every line of that rule and the sentence against counting it", () => {
  const { problems } = compare(
    counts({ [TYPEOF]: { "a.ts": 2 } }),
    at(TYPEOF, "a.ts", 9, 3, 14)
  );
  assert.equal(problems.length, 1);
  assert.equal(
    problems[0],
    "a.ts: 3 findings of anti-slop/no-runtime-typeof, 2 counted, on lines 3, 9, 14. Fix the finding; counts are raised only by the integrator, with `pnpm lint:counts --adopt`."
  );
});

test("a fixed finding fails until the entry is lowered, and --lower drops entries at zero", () => {
  const { lowered, problems } = compare(
    counts({ [TYPEOF]: { "a.ts": 2, "b.ts": 1 } }),
    at(TYPEOF, "a.ts", 3)
  );
  assert.equal(problems.length, 2);
  assert.match(
    problems[0] ?? "",
    /^a\.ts: 1 findings .* 2 counted\. Fix: run `pnpm lint:counts --lower`/u
  );
  assert.deepEqual(plain(lowered), { [TYPEOF]: { "a.ts": 1 } });
});

test("--move carries what the old file lost, never more than the new file has", () => {
  const before = counts({ [TYPEOF]: { "a.ts": 3 } });
  const found = countFindings([
    ...at(TYPEOF, "a.ts", 1),
    ...at(TYPEOF, "b.ts", 1, 2, 3),
  ]);
  const { carried, counts: after } = move(before, found, "a.ts", "b.ts");
  // a.ts lost 2; b.ts has 3, one of them written alongside the move: only 2 are carried.
  assert.equal(carried, 2);
  assert.deepEqual(plain(after), { [TYPEOF]: { "a.ts": 1, "b.ts": 2 } });
  assert.deepEqual(plain(before), { [TYPEOF]: { "a.ts": 3 } });
});

test("--adopt counts the named presets, says each entry it adds or raises, and leaves other rules alone", () => {
  const before = counts({
    "landmines/no-fixed-sleep": { "t.ts": 1 },
    [TYPEOF]: { "a.ts": 1 },
  });
  const found = countFindings([
    ...at(TYPEOF, "a.ts", 1, 2),
    ...at(TYPEOF, "c.ts", 5),
    ...at("react/hook-use-state", "ui/use.ts", 4),
  ]);
  const {
    counts: after,
    raised,
    refused,
  } = adopt(before, found, ["anti-slop/"]);
  assert.deepEqual(refused, []);
  assert.deepEqual(raised, [
    "a.ts: anti-slop/no-runtime-typeof 1 → 2",
    "c.ts: anti-slop/no-runtime-typeof 0 → 1",
  ]);
  assert.deepEqual(plain(after), {
    "landmines/no-fixed-sleep": { "t.ts": 1 },
    [TYPEOF]: { "a.ts": 2, "c.ts": 1 },
  });
});

test("--adopt refuses a prefix that is not a counted preset, the empty one and landmines' included", () => {
  const before = counts({ [TYPEOF]: { "a.ts": 1 } });
  const found = countFindings(at(TYPEOF, "a.ts", 1, 2));
  for (const prefixes of [[], [""], ["landmines/"], ["anti-slop/", "x/"]]) {
    const { counts: after, raised, refused } = adopt(before, found, prefixes);
    assert.equal(after, before);
    assert.deepEqual(raised, []);
    assert.equal(refused.length, 1);
    assert.match(
      refused[0] ?? "",
      /^--adopt takes one or more of anti-slop\/, gdp-ts\/, react\/, jsx-a11y\//u
    );
  }
});

test("--adopt never counts a finding under a template, and says which it left", () => {
  const found = countFindings([
    ...at(TYPEOF, "workers/greeter/tests/compose.test.ts", 1, 2, 3),
    ...at(TYPEOF, "workers/sample-service/src/index.ts", 7),
    ...at(TYPEOF, "workers/other/src/index.ts", 7),
  ]);
  const {
    counts: after,
    raised,
    refused,
  } = adopt(counts({}), found, ["anti-slop/"]);
  assert.deepEqual(plain(after), {
    [TYPEOF]: { "workers/other/src/index.ts": 1 },
  });
  assert.deepEqual(raised, [
    "workers/other/src/index.ts: anti-slop/no-runtime-typeof 0 → 1",
  ]);
  assert.deepEqual(refused, [
    "workers/greeter/tests/compose.test.ts: 3 findings of anti-slop/no-runtime-typeof not counted: a template starts at zero, so fix them.",
    "workers/sample-service/src/index.ts: 1 findings of anti-slop/no-runtime-typeof not counted: a template starts at zero, so fix them.",
  ]);
});

test("a lint of some paths compares only the files under them, and never reads the others as fixed", () => {
  const all = counts({
    [TYPEOF]: {
      "scripts/a.ts": 1,
      "workers/todoist-extra/src/b.ts": 1,
      "workers/todoist/src/a.ts": 2,
      "workers/todoist/tests/c.test.ts": 1,
    },
  });
  const linted = within(all, ["workers/todoist/"]);
  assert.deepEqual(plain(linted), {
    [TYPEOF]: {
      "workers/todoist/src/a.ts": 2,
      "workers/todoist/tests/c.test.ts": 1,
    },
  });
  const found = [
    ...at(TYPEOF, "workers/todoist/src/a.ts", 3, 9),
    ...at(TYPEOF, "workers/todoist/tests/c.test.ts", 4),
  ];
  assert.deepEqual(compare(linted, found).problems, []);
  assert.equal(
    compare(all, found).problems.length,
    2,
    "the whole list against a partial lint reads the unlinted files as fixed"
  );
});

test("a partial lint still fails on more findings, and on fewer, in a file it linted", () => {
  const linted = within(
    counts({ [TYPEOF]: { "workers/todoist/src/a.ts": 2 } }),
    ["workers/todoist"]
  );
  assert.equal(
    compare(linted, at(TYPEOF, "workers/todoist/src/a.ts", 1, 2, 3)).problems
      .length,
    1
  );
  assert.equal(
    compare(linted, at(TYPEOF, "workers/todoist/src/a.ts", 1)).problems.length,
    1
  );
});
