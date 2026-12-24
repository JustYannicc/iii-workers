// What a function takes, held against Atlassian's own documents: which fields there are, which are
// needed, and that nothing a caller adds is dropped without a word.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import {
  narrowed,
  openDefinitions,
  strangersIn,
  takingProblems,
} from "../src/narrow.ts";
import { schemasOf } from "../src/schemas.ts";
import { tables } from "../src/tables.ts";

const operation = (name: string) => {
  const found = tables.jira.operations.find((each) => each.name === name);
  assert.ok(found, name);
  return found;
};

for (const [name, table] of Object.entries(tables)) {
  test(`every operation of ${name} still has its schemas once unknown fields are kept`, () => {
    assert.equal(
      schemasOf(table, { defs: openDefinitions }).length,
      table.operations.length
    );
  });
}

test("a field that is needed has to be taken, but for one Atlassian does not have itself", () => {
  const { input } = operation("add-worklog");
  assert.deepEqual(takingProblems(tables.jira, input, ["body.timeSpent"]), [
    "needs issueIdOrKey, which it does not take",
  ]);
  // Its document needs targetToMultipleSourceMapping, and has targetToSourcesMapping.
  assert.deepEqual(
    takingProblems(tables.jira, operation("submit-bulk-move").input, [
      "body.targetToSourcesMapping",
    ]),
    []
  );
});

test("a field nobody takes stays in the call, for the function to refuse by its name", () => {
  const { input } = operation("assign-issue");
  const [found] = schemasOf(
    { ...tables.jira, operations: [operation("assign-issue")] },
    {
      defs: openDefinitions,
      input: () =>
        narrowed(tables.jira, input, ["body.accountId", "issueIdOrKey"]),
    }
  );
  assert.ok(found);
  const call = {
    body: { accountId: "u-1", emailAddress: "ada@example.com" },
    issueIdOrKey: "PROJ-1",
    notify: true,
  };
  assert.deepEqual(Schema.decodeUnknownSync(found.input)(call), call);
});

test("a value that has no fields is reported where fields of it are taken", () => {
  for (const held of [[{ a: "HID" }], "HID", 7, null, true]) {
    assert.deepEqual(strangersIn({ b: held }, ["b.a"]), ["b"]);
    assert.deepEqual(strangersIn({ b: { c: held } }, ["b.c.d", "b.e"]), [
      "b.c",
    ]);
  }
  // Taken whole, it may be anything; and what is there as fields is held field by field.
  assert.deepEqual(strangersIn({ b: ["x"] }, ["b"]), []);
  assert.deepEqual(strangersIn({ b: { a: "x" } }, ["b.a"]), []);
  assert.deepEqual(strangersIn({ b: { a: "x", c: "HID" } }, ["b.a"]), ["b.c"]);
});
