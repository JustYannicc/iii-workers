// Merge requests and issues: lists, and a view with approvals. Changes are in asks.test.ts.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  diffMr,
  listIssues,
  listMrCommits,
  listMrs,
  viewMr,
} from "../src/contracts.ts";
import {
  gitlab,
  headOf,
  issue,
  mergeRequest,
  ok,
  pipeline,
  user,
  versionOf,
} from "./fixtures.ts";

test("listing merge requests across GitLab means the account's assigned ones, open", async () => {
  const { run, sent } = gitlab(ok([mergeRequest]));
  const result = await run(call(listMrs, { labels: ["bug", "p1"] }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.merge_requests[0]?.iid, 12);
  assert.equal(sent[0]?.path, "/api/v4/merge_requests");
  assert.deepEqual(sent[0]?.query, {
    labels: "bug,p1",
    per_page: "20",
    scope: "assigned_to_me",
    state: "opened",
  });
  // Naming a reviewer looks at everyone's, not only the account's.
  const reviewing = gitlab(ok([]));
  await reviewing.run(call(listMrs, { reviewer: "ada" }));
  assert.equal(reviewing.sent[0]?.query?.scope, "all");
  // In a project, no scope.
  const inProject = gitlab(ok([]));
  await inProject.run(
    call(listMrs, { project: "team/engine", state: "merged" })
  );
  assert.equal(
    inProject.sent[0]?.path,
    "/api/v4/projects/team%2Fengine/merge_requests"
  );
  assert.equal(inProject.sent[0]?.query?.scope, undefined);
});

test("a merge request's view carries its pipeline and who approved it", async () => {
  const { run } = gitlab((request) =>
    request.path.endsWith("/approvals")
      ? ok({ approvals_left: 1, approved_by: [{ user }] })
      : ok({ ...mergeRequest, head_pipeline: pipeline })
  );
  const result = await run(call(viewMr, { iid: 12, project: "team/engine" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.approved_by.map(({ username }) => username),
    ["ada"]
  );
  assert.equal(result.success.approvals_left, 1);
  assert.equal(result.success.head_pipeline?.status, "failed");
});

test("issues across GitLab are the account's assigned ones by default", async () => {
  const listed = gitlab(ok([issue]));
  const result = await listed.run(call(listIssues, {}));
  assert.ok(result._tag === "Success");
  assert.equal(listed.sent[0]?.query?.scope, "assigned_to_me");
});

test("a list says the page to read next from GitLab's link header, and null on the last page", async () => {
  const link =
    '<https://gitlab.example.com/api/v4/merge_requests?page=3&per_page=20>; rel="next", <https://gitlab.example.com/api/v4/merge_requests?page=1&per_page=20>; rel="first"';
  const more = gitlab({ ...ok([mergeRequest]), headers: { link } });
  const first = await more.run(call(listMrs, { page: 2 }));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.next_page, 3);
  assert.equal(more.sent[0]?.query?.page, "2");
  // Both short pages lack a next link.
  const last = gitlab({
    ...ok([mergeRequest]),
    headers: {
      link: '<https://gitlab.example.com/api/v4/merge_requests?page=1&per_page=20>; rel="first"',
    },
  });
  const ended = await last.run(call(listMrs, {}));
  assert.ok(ended._tag === "Success");
  assert.equal(ended.success.next_page, null);
  const bare = gitlab(ok([]));
  const none = await bare.run(call(listIssues, {}));
  assert.ok(none._tag === "Success");
  assert.equal(none.success.next_page, null);
});

test("a merge request's commits come a page at a time, with the page after", async () => {
  const commit = {
    author_name: "Ada",
    committed_date: "2026-12-02T10:15:00Z",
    id: "a".repeat(40),
    short_id: "aaaaaaaa",
    title: "Fix the thing",
  };
  const { run, sent } = gitlab({
    ...ok([commit]),
    headers: {
      link: '<https://gitlab.example.com/api/v4/projects/7/merge_requests/12/commits?page=2&per_page=5>; rel="next"',
    },
  });
  const result = await run(
    call(listMrCommits, { iid: 12, per_page: 5, project: "team/engine" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.commits.map(({ short_id }) => short_id),
    ["aaaaaaaa"]
  );
  assert.equal(result.success.next_page, 2);
  assert.equal(
    sent[0]?.path,
    "/api/v4/projects/team%2Fengine/merge_requests/12/commits"
  );
  assert.deepEqual(sent[0]?.query, { per_page: "5" });
});

test("a diff comes with the head it belongs to, and with none when somebody pushed meanwhile", async () => {
  const file = {
    deleted_file: false,
    diff: "@@ -1 +1 @@\n-a\n+b",
    new_file: false,
    new_path: "a",
    old_path: "a",
    renamed_file: false,
  };
  const reading = async (versions: readonly number[]) => {
    const left = [...versions];
    const { run } = gitlab((request) => {
      if (!request.path.endsWith("/versions")) {
        return ok([file]);
      }
      const id = left.shift();
      return id === undefined ? { body: {}, status: 500 } : ok([versionOf(id)]);
    });
    const result = await run(call(diffMr, { iid: 12, project: "42" }));
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success.diffs, [file]);
    const { sha, version } = result.success;
    return { sha, version };
  };
  const none = { sha: undefined, version: undefined };
  assert.deepEqual(await reading([2, 2]), { sha: headOf(2), version: 2 });
  assert.deepEqual(await reading([2, 3]), none);
  // A look that fails costs the head, never the diff.
  assert.deepEqual(await reading([2]), none);
  assert.deepEqual(await reading([]), none);
});
