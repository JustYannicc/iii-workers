import assert from "node:assert/strict";

import { test } from "vitest";

import {
  openConnections,
  defaultValue,
  initial,
  isReference,
  itemTitle,
  limits,
  missingLabels,
  modelOptions,
  pointer,
  referenceState,
  requiresReference,
  readOnlyValue,
  sectionNeedsAttention,
  sectionsOf,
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
  assert.equal(referenceState("Env://HIDDEN"), "Server key selected");
  assert.equal(referenceState("secret://HIDDEN"), "Key selected");
  assert.equal(referenceState(undefined), "No key yet");
  assert.equal(referenceState("HIDDEN"), "Check the credential in Connections");
});

test("Open Connections asks the workspace for this worker's row", () => {
  const opened: unknown[] = [];
  openConnections(
    {
      open: (request) => {
        opened.push(request);
      },
    },
    "example & more"
  );
  assert.deepEqual(opened, [
    { pageId: "connect-accounts", context: { worker: "example & more" } },
  ]);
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

test("sections preserve order, include ungrouped settings and never duplicate controls", () => {
  const schema = { properties: { a: {}, b: {}, c: {}, d: {} } };
  assert.deepEqual(sectionsOf(schema), []);
  assert.deepEqual(
    sectionsOf({
      ...schema,
      "x-sections": [
        { title: "First", fields: ["c", "a", "missing"] },
        { title: "Second", fields: ["c", "b"] },
        { title: "", fields: ["d"] },
      ],
    }),
    [
      { title: "First", keys: ["c", "a"] },
      { title: "Second", keys: ["b"] },
      { title: "Other settings", keys: ["d"] },
    ]
  );
  assert.equal(readOnlyValue(false), "Off");
  assert.equal(readOnlyValue(0), "0");
  assert.equal(readOnlyValue(""), "Not set");
});

test("list headings use declared, non-secret names only", () => {
  const publicName = { type: "string" };
  const schema = {
    "x-item-title": "name",
    items: {
      properties: { name: publicName, key: { ...publicName, writeOnly: true } },
    },
  };
  assert.equal(itemTitle(schema, { name: "Sample" }), "Sample");
  assert.equal(itemTitle(schema, { name: "secret://HIDDEN" }), "");
  assert.equal(itemTitle(schema, { name: `\${NAME}` }), "");
  assert.equal(
    itemTitle({ ...schema, "x-item-title": "key" }, { key: "hidden" }),
    ""
  );
  assert.equal(
    itemTitle({ ...schema, "x-item-title": "other" }, { other: "hidden" }),
    ""
  );
});

test("sections open on nested validation errors and missing setup in the draft", () => {
  const schema = { properties: { items: { "x-required-for-use": true } } };
  const errors = new Map([["/limits/time", "Required"]]);
  assert.ok(sectionNeedsAttention(schema, ["limits"], {}, errors));
  assert.ok(!sectionNeedsAttention(schema, ["limit"], {}, errors));
  assert.ok(sectionNeedsAttention(schema, ["items"], { items: [] }, undefined));
  assert.ok(
    !sectionNeedsAttention(schema, ["items"], { items: ["one"] }, undefined)
  );
});

test("a saved model stays visible without replacing it or offering duplicates", () => {
  const listed = [{ id: "vendor::model", label: "Example" }];
  assert.deepEqual(modelOptions(listed, "vendor::model"), listed);
  assert.deepEqual(modelOptions(null, "older"), [
    { id: "older", label: "older" },
  ]);
  assert.deepEqual(modelOptions([], ""), []);
});
