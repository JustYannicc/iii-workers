import assert from "node:assert/strict";

import { test } from "vitest";

import {
  connectionsLink,
  defaultValue,
  initial,
  isReference,
  limits,
  missingLabels,
  pointer,
  referenceState,
  requiresReference,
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

test("credential fields only show the storage location and link by worker", () => {
  const secret = { pattern: "[Ss][Ee][Cc][Rr][Ee][Tt]" };
  assert.ok(isReference({ anyOf: [secret, { type: "null" }] }));
  assert.ok(isReference({ allOf: [{ writeOnly: true }] }));
  assert.equal(isReference({ properties: { secret } }), false);
  assert.equal(referenceState("Env://HIDDEN"), "Set through the environment");
  assert.equal(
    referenceState("secret://HIDDEN"),
    "Reference set in the secrets worker"
  );
  assert.equal(referenceState(undefined), "No reference set");
  assert.equal(referenceState("HIDDEN"), "Check the credential in Connections");
  const link = connectionsLink("example & more");
  assert.equal(
    link,
    "#/worker/connect/connect-accounts?context=%7B%22worker%22%3A%22example%20%26%20more%22%7D"
  );
});

test("only entries that need a credential to be created require host setup", () => {
  const key = { writeOnly: true };
  const group = { properties: { key }, required: ["key"] };
  assert.equal(requiresReference(group), true);
  assert.equal(requiresReference({ properties: { key } }), false);
  assert.equal(
    requiresReference({ properties: { group }, required: ["group"] }),
    true
  );
  assert.equal(requiresReference({ anyOf: [group, { type: "string" }] }), true);
  assert.equal(requiresReference({ type: "array", items: group }), false);
  assert.equal(isReference(group), false);
});
