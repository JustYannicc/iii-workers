// Writes that Atlassian only begins, by its documents: which they are, and what their contracts say.
import assert from "node:assert/strict";

import { test } from "vitest";

import held from "../openapi/tasks.json" with { type: "json" };
import { tables } from "../src/tables.ts";
import { beginsTask, begunSaid, begunSchema } from "../src/tasks.ts";

const all = Object.values(tables).flatMap((table) =>
  table.operations.map((operation) => ({ operation, table }))
);
const begun = all.filter(
  ({ operation, table }) => beginsTask(table, operation) !== undefined
);

test("each of them is a write there is, and says that it only begins", () => {
  assert.deepEqual(
    begun
      .map(({ operation }) => `${operation.method} ${operation.path}`)
      .toSorted(),
    [
      ...Object.values(held).flatMap((operations) => Object.keys(operations)),
      // The bulk operations have a task of another sort.
      "POST /rest/api/3/bulk/issues/fields",
    ].toSorted()
  );
  assert.ok(begun.length > 0);
  for (const { operation, table } of begun) {
    assert.equal(operation.effect, "write", operation.name);
    assert.match(
      begunSaid(table, operation),
      /^ It (?:only begins|may only begin) the work, and answers so \(started\): jira::api::get-(?:task|bulk-operation-progress) says how it ends\.$/u
    );
  }
});

test("one that can also be done at once answers either, and every other answer stays as documented", () => {
  const answer = { type: "null" };
  const schemaOf = (name: string) => {
    const found =
      all.find(({ operation }) => operation.name === name) ?? assert.fail(name);
    return begunSchema(found.table, found.operation, answer);
  };
  const always = schemaOf("delete-priority");
  assert.deepEqual(always.required, [
    "finished",
    "look",
    "started",
    "task",
    "task_id",
  ]);
  assert.deepEqual(schemaOf("publish-draft-workflow-scheme").anyOf, [
    always,
    answer,
  ]);
  assert.equal(schemaOf("delete-project"), answer);
  const { properties = {}, required } = schemaOf("submit-bulk-edit");
  assert.deepEqual(required, always.required);
  // The work has begun by then, so no form of the task may fail the answer.
  assert.match(
    JSON.stringify(properties),
    /"task":\{"description":"[^"]*jira::api::get-bulk-operation-progress[^"]*"\}/u
  );
});
