import assert from "node:assert/strict";

import { test } from "vitest";

import {
  defaultValue,
  initial,
  isReference,
  limits,
  missingLabels,
  pointer,
  without,
} from "../src/settings-fields.ts";

test("a nested edit preserves unknown fields, disabled flags and empty lists", () => {
  const saved = { keep: false, reset: 90, other: [] };
  assert.deepEqual(without(saved, "reset"), { keep: false, other: [] });
  assert.equal(saved.reset, 90);
  assert.equal(defaultValue({ default: 0 }), 0);
  assert.equal(defaultValue({ default: false }), false);
  assert.equal(pointer(["a/b", "~key"]), "/a~1b/~0key");
});

test("new list items start with required fields and the first allowed value", () => {
  assert.deepEqual(
    initial({
      type: "object",
      required: ["mode"],
      properties: {
        mode: { enum: ["ask", "skip"] },
        optional: { type: "number" },
      },
    }),
    { mode: "ask" }
  );
  assert.equal(
    limits({ type: "integer", minimum: 0, maximum: 60 }),
    "Minimum 0 · Maximum 60 · Whole numbers"
  );
  assert.equal(isReference({ writeOnly: true }), true);
});

test("an empty required setting needs attention while false and zero are valid", () => {
  const field = { "x-required-for-use": true, title: "Vault", default: "" };
  const schema = {
    properties: {
      vault: field,
      optional: { default: "" },
      enabled: { ...field, default: false },
      count: { ...field, default: 0 },
    },
  };
  assert.deepEqual(missingLabels(schema, {}), ["Vault"]);
  assert.deepEqual(missingLabels(schema, { vault: "  " }), ["Vault"]);
  assert.deepEqual(missingLabels(schema, { vault: "Example" }), []);
});
