import assert from "node:assert/strict";

import { test } from "vitest";

import {
  RUN_CORES,
  runCores,
  shareOf,
  testSplit,
  typecheckProjects,
} from "./run-cores.ts";

test("a run's share is the cores divided among the slots, at least one", () => {
  assert.equal(shareOf(18, 3), 6);
  assert.equal(shareOf(8, 3), 2);
  assert.equal(shareOf(2, 3), 1);
});

test("unset or not a whole number above zero is uncapped", () => {
  assert.equal(runCores({}), undefined);
  assert.equal(runCores({ [RUN_CORES]: "0" }), undefined);
  assert.equal(runCores({ [RUN_CORES]: "two" }), undefined);
  assert.equal(runCores({ [RUN_CORES]: "4" }), 4);
});

test("packages at once times workers each, and typecheck's projects, stay within the share", () => {
  for (const cores of [1, 2, 3, 4, 5, 6, 9, 16]) {
    const { packages, workers } = testSplit(cores);
    assert.ok(packages >= 1 && workers >= 1, `${cores}`);
    assert.ok(packages * workers <= Math.max(cores, 1), `${cores}`);
    for (const checkers of [1, 2]) {
      const running = typecheckProjects(cores, checkers) * checkers;
      assert.ok(running <= Math.max(cores, checkers), `${cores} ${checkers}`);
    }
  }
});
