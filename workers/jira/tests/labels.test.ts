// Labels one by one: what somebody else did to them meanwhile stays.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { BY_HAND } from "../src/by-hand.ts";
import { updateIssue } from "../src/contracts.ts";
import { ok, worker } from "./worker.ts";

const ISSUE = { key: "PROJ-1", names: { issue: "Fix the roof" } };

test("a label is added and another taken off, and one that came meanwhile stays", async () => {
  const { approved, jira, sent } = worker();
  const issue = jira.issues.get("PROJ-1");
  assert.ok(issue);
  issue.fields.labels = ["roof", "from-somebody-else"];
  const { before } = ok(
    await approved(updateIssue, {
      ...ISSUE,
      add_labels: ["urgent"],
      remove_labels: ["roof"],
    })
  );
  assert.deepEqual(issue.fields.labels, ["from-somebody-else", "urgent"]);
  assert.deepEqual(before, { labels: ["roof", "from-somebody-else"] });
  // Never the whole list, which would be how it was when it was read.
  assert.deepEqual(sent.at(-1)?.body, {
    fields: {},
    update: { labels: [{ add: "urgent" }, { remove: "roof" }] },
  });
});

test("the person reads which labels come and which go", () => {
  const said = JSON.stringify(
    BY_HAND["issues::update"].asked.shown({
      ...ISSUE,
      add_labels: ["urgent", "wet"],
      remove_labels: ["roof"],
    })
  );
  assert.match(said, /adding labels.*urgent.*wet/u);
  assert.match(said, /taking off labels.*roof/u);
});

test("labels are replaced or changed one by one, and none is both", async () => {
  const { run } = worker();
  for (const [labels, why] of [
    [{ add_labels: ["a"], labels: ["b"] }, /not both/u],
    [{ add_labels: ["a"], remove_labels: ["a"] }, /in add_labels and in/u],
    [{ add_labels: ["two words"] }, /add_labels/u],
    [{ remove_labels: [] }, /remove_labels/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, for a readable failure.
    const result = await run(call(updateIssue, { ...ISSUE, ...labels }));
    assert.ok(result._tag === "Failure");
    assert.match(String(result.failure), why);
  }
});
