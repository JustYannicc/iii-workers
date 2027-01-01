import assert from "node:assert/strict";

import { test } from "vitest";

import { mismatches } from "../src/testing/tool-schemas.ts";

test("an empty schema takes any value, also an object in a field nobody listed", () => {
  const open = { additionalProperties: {}, type: "object" };
  for (const value of ["words", 4, null, [{ a: 1 }], { deep: { er: true } }]) {
    assert.deepEqual(mismatches({}, value), []);
    assert.deepEqual(mismatches(open, { any: value }), []);
  }
});

test("a schema that lists its fields still takes no other one", () => {
  const closed = { properties: { a: { type: "string" } }, type: "object" };
  assert.deepEqual(mismatches(closed, { a: "x", b: {} }), [
    "/b: is no field of this tool",
  ]);
  assert.deepEqual(mismatches(closed, { a: 1 }), ["/a: is no string"]);
});
