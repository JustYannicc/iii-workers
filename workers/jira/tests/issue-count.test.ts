// How many issues go with a project that is deleted: Jira's search says it, and where it does not, nobody
// is asked to delete a project without it.
import assert from "node:assert/strict";

import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import * as jira from "../src/contracts.ts";
import { examples } from "./examples.ts";
import { make, THERE } from "./jira-answers.ts";
import { taking } from "./taking.ts";

const SEARCH = "/rest/api/3/project/search?status=live&status=archived";
const KEY = "api::delete-project";
const { call: input } = examples[KEY];
const deleting = async (
  theres: readonly Readonly<Record<string, Schema.Json>>[]
) =>
  await make(
    theres.map((there) => ({
      allowed: true,
      contract: taking(jira.apiDeleteProject),
      input,
      there: { ...THERE, ...there },
    }))
  );

test("the issues of a project are counted by the search, for the one with its id", async () => {
  const [made] = await deleting([{}]);
  assert.equal(made?.result._tag, "Success", JSON.stringify(made?.result));
  assert.ok(made?.queries.includes(`${SEARCH}?expand=insight&id=10000`));
  assert.equal(made?.sent.at(-1), "DELETE /rest/api/3/project/WEB");
});

test("a project whose issues Jira does not count, or counts otherwise by then, is not deleted", async () => {
  const all = await deleting(
    [
      [{ id: "10000" }],
      [{ id: "10000", insight: {} }],
      [{ id: "10009", insight: { totalIssueCount: 42 } }],
      [{ id: "10000", insight: { totalIssueCount: 43 } }],
    ].map((values) => ({ [SEARCH]: { values } }))
  );
  const why = all.map(({ result, sent }) => {
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure instanceof NotWhatWasApproved);
    assert.ok(sent.every((one) => one.startsWith("GET ")));
    return result.failure.message;
  });
  for (const message of why.slice(0, 3)) {
    assert.match(message, /a person deletes it in Jira's settings/u);
  }
});
