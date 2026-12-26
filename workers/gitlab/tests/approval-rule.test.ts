// A change of an approval rule through gitlab::api: GitLab takes off every approver it does not name, so
// one that only sets the number is refused, and says which are missing.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { api, describeApi } from "../src/contracts.ts";
import { lineOf } from "./change.ts";
import { fromSession, gitlab, ok } from "./fixtures.ts";

const P = "/api/v4/projects/team%2Fengine";
const RULES = [
  `${P}/approval_rules/7`,
  `${P}/merge_requests/12/approval_rules/7`,
];
const PEOPLE = "user_ids or usernames";
const CASES = [
  [{ approvals_required: 1 }, `${PEOPLE} and group_ids`],
  [{ approvals_required: 1, user_ids: [7] }, "group_ids"],
  [{ approvals_required: 1, usernames: ["ada"] }, "group_ids"],
  [{ approvals_required: 1, group_ids: [] }, PEOPLE],
] as const;

test.each(RULES)("%s: what a change leaves out is named", async (path) => {
  await Promise.all(
    CASES.map(async ([body, missing]) => {
      const input = { body, method: "PUT", path } as const;
      const worker = gitlab(ok({}));
      const result = await worker.run(call(api, input, fromSession));
      assert.ok(result._tag === "Failure");
      const said = String(result.failure);
      assert.ok(said.includes(`leaves out ${missing}, and GitLab`), said);
      assert.equal(worker.sent.length, 0);
      assert.match(await lineOf(describeApi, input), /^This will be refused/u);
    })
  );
});

test("one that names them all goes no way either, and is not said to leave any out", async () => {
  const input = {
    body: { approvals_required: 1, group_ids: [], user_ids: [7] },
    method: "PUT",
    path: `${P}/approval_rules/7`,
  } as const;
  const { run, sent } = gitlab(ok({}));
  const result = await run(call(api, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.match(String(result.failure), /a person does it in GitLab/u);
  assert.doesNotMatch(String(result.failure), /leaves out/u);
  assert.equal(sent.length, 0);
});

test("publishing all drafts names what publishes one, since a review leaves those there alone", async () => {
  const input = {
    method: "POST",
    path: `${P}/merge_requests/12/draft_notes/bulk_publish`,
  } as const;
  const { run, sent } = gitlab(ok({}));
  const result = await run(call(api, input, fromSession));
  assert.ok(result._tag === "Failure");
  const said = String(result.failure);
  assert.match(said, /draft_notes\/\{draft_id\}\/publish for each draft/u);
  assert.doesNotMatch(said, /mr::review/u);
  assert.equal(sent.length, 0);
});
