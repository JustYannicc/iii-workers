// Merge requests and issues: lists, a view with approvals, comments on a line, replies.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  closeIssue,
  commentMr,
  createMr,
  listIssues,
  listMrCommits,
  listMrs,
  mergeMr,
  replyMr,
  viewMr,
} from "../src/contracts.ts";
import {
  discussion,
  gitlab,
  mergeRequest,
  ok,
  pipeline,
  project,
  user,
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

test("a comment on a line is pinned to the versions of the diff it was written against", async () => {
  const refs = { base_sha: "b", head_sha: "h", start_sha: "s" };
  const { run, sent } = gitlab((request) =>
    request.method === "GET"
      ? ok({ ...mergeRequest, diff_refs: refs })
      : ok(discussion)
  );
  const result = await run(
    call(commentMr, {
      body: "Why this?",
      iid: 12,
      line: 18,
      path: "src/a.ts",
      project: "42",
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.discussion_id, discussion.id);
  assert.deepEqual(sent[1]?.body, {
    body: "Why this?",
    position: {
      ...refs,
      new_line: 18,
      new_path: "src/a.ts",
      old_path: "src/a.ts",
      position_type: "text",
    },
  });
  // An unchanged line names both its numbers, and a renamed file its old path.
  const both = gitlab((request) =>
    request.method === "GET"
      ? ok({ ...mergeRequest, diff_refs: refs })
      : ok(discussion)
  );
  await both.run(
    call(commentMr, {
      body: "x",
      iid: 12,
      line: 20,
      old_line: 18,
      old_path: "src/old.ts",
      path: "src/a.ts",
      project: "42",
    })
  );
  assert.deepEqual(both.sent[1]?.body, {
    body: "x",
    position: {
      ...refs,
      new_line: 20,
      new_path: "src/a.ts",
      old_line: 18,
      old_path: "src/old.ts",
      position_type: "text",
    },
  });
  // A line without a file is refused before anything is sent.
  const loose = gitlab(ok(discussion));
  const refused = await loose.run(
    call(commentMr, { body: "x", iid: 12, line: 3, project: "42" })
  );
  assert.equal(refused._tag, "Failure");
  assert.equal(loose.sent.length, 0);
});

test("a reply that also resolves answers first, then resolves the thread", async () => {
  const { run, sent } = gitlab(ok(discussion));
  const result = await run(
    call(replyMr, {
      body: "Done.",
      discussion_id: discussion.id,
      iid: 12,
      project: "42",
      resolve: true,
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    sent.map(({ body, method, path }) => [
      method,
      path.split("/merge_requests/12")[1],
      body,
    ]),
    [
      ["POST", `/discussions/${discussion.id}/notes`, { body: "Done." }],
      ["PUT", `/discussions/${discussion.id}`, { resolved: true }],
    ]
  );
});

test("opening a merge request without a target opens it into the default branch", async () => {
  const { run, sent } = gitlab((request) =>
    request.method === "GET" ? ok(project) : ok(mergeRequest)
  );
  await run(
    call(createMr, {
      labels: ["a", "b"],
      project: "team/engine",
      source_branch: "x",
      title: "T",
    })
  );
  assert.deepEqual(sent[1]?.body, {
    labels: "a,b",
    source_branch: "x",
    target_branch: "main",
    title: "T",
  });
});

test("merging once the pipeline passes names it both ways, for old and new GitLab", async () => {
  const { run, sent } = gitlab(ok(mergeRequest));
  await run(
    call(mergeMr, {
      iid: 12,
      project: "42",
      sha: "abc123",
      when_pipeline_succeeds: true,
    })
  );
  assert.deepEqual(sent[0]?.body, {
    auto_merge: true,
    merge_when_pipeline_succeeds: true,
    sha: "abc123",
  });
  assert.equal(sent[0]?.method, "PUT");
});

test("issues: the account's assigned ones by default, and a close with a comment comments first", async () => {
  const issue = {
    assignees: [],
    author: user,
    closed_at: null,
    confidential: false,
    created_at: "2026-12-01T10:00:00.000Z",
    description: null,
    due_date: null,
    id: 77,
    iid: 3,
    labels: [],
    milestone: null,
    project_id: 42,
    state: "opened",
    title: "Broken",
    updated_at: "2026-12-01T10:00:00.000Z",
    user_notes_count: 0,
    web_url: "https://gitlab.example.com/team/engine/-/issues/3",
  };
  const listed = gitlab(ok([issue]));
  const result = await listed.run(call(listIssues, {}));
  assert.ok(result._tag === "Success");
  assert.equal(listed.sent[0]?.query?.scope, "assigned_to_me");
  const note = {
    author: user,
    body: "Fixed in !12",
    created_at: "t",
    id: 1,
    system: false,
  };
  const closing = gitlab((request) =>
    request.method === "POST" ? ok(note) : ok({ ...issue, state: "closed" })
  );
  const closed = await closing.run(
    call(closeIssue, { comment: "Fixed in !12", iid: 3, project: "42" })
  );
  assert.ok(closed._tag === "Success");
  assert.equal(closed.success.state, "closed");
  assert.deepEqual(
    closing.sent.map(({ body, method }) => [method, body]),
    [
      ["POST", { body: "Fixed in !12" }],
      ["PUT", { state_event: "close" }],
    ]
  );
});

test("a list says the page to read next from GitLab's link header, and null on the last page", async () => {
  const link =
    '<https://gitlab.example.com/api/v4/merge_requests?page=3&per_page=20>; rel="next", <https://gitlab.example.com/api/v4/merge_requests?page=1&per_page=20>; rel="first"';
  const more = gitlab({ ...ok([mergeRequest]), headers: { link } });
  const first = await more.run(call(listMrs, { page: 2 }));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.next_page, 3);
  assert.equal(more.sent[0]?.query?.page, "2");
  // The last page names no rel="next"; an answer without a link header is the last page too.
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
