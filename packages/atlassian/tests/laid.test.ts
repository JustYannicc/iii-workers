// A call laid over what is there: what it gives counts, also when that is null, and what it leaves
// out stays.
import assert from "node:assert/strict";

import { test } from "vitest";

import { bodyOver, laidOver } from "../src/laid.ts";

test("what a call gives takes the place of what is there, and the rest stays", () => {
  assert.deepEqual(
    laidOver({ a: 1, b: { c: 2 }, d: null, e: 5 }, { b: "new", e: null }),
    { a: 1, b: "new", e: null }
  );
  assert.deepEqual(laidOver(undefined, { a: 1 }), { a: 1 });
  assert.deepEqual(laidOver([1], undefined), {});
  assert.deepEqual(
    bodyOver({ body: { name: "New" }, id: "3" }, { goal: "x" }),
    {
      body: { goal: "x", name: "New" },
      id: "3",
    }
  );
});
