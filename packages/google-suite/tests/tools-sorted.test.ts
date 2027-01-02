import assert from "node:assert/strict";

import { test } from "vitest";

import {
  googleToolTable,
  unsortedFunctions,
} from "../src/testing/tools-sorted.ts";

test("a function missing from the contracts points to the day Google's tool lists were read", () => {
  assert.match(googleToolTable.read_on, /^\d{4}-\d{2}-\d{2}$/u);
  const problems = unsortedFunctions("notes", [], ["notes::list"]);
  assert.equal(problems.length, 1);
  assert.ok(problems[0]?.includes(googleToolTable.read_on) === true);
});
