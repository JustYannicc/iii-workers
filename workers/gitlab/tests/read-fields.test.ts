import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  diffMr,
  listIssues,
  listMrs,
  viewCommit,
  viewMr,
} from "../src/contracts.ts";
import { gitlab, mergeRequest, ok } from "./fixtures.ts";

const mr = { iid: 12, project: "42" };

test("only the merge request view carries GitLab's change count as text", async () => {
  const counts = ["12", "1000+", null, 0, 34].map(async (changes_count) => {
    const { run } = gitlab(({ path }) =>
      path.endsWith("/approvals")
        ? ok({ approved_by: [] })
        : ok({ ...mergeRequest, changes_count })
    );
    const result = await run(call(viewMr, mr));
    assert.ok(result._tag === "Success");
    return result.success.changes_count;
  });
  assert.deepEqual(await Promise.all(counts), [
    "12",
    "1000+",
    undefined,
    "0",
    "34",
  ]);
  const { run } = gitlab(ok([{ ...mergeRequest, changes_count: "12" }]));
  const listed = await run(call(listMrs, {}));
  assert.ok(listed._tag === "Success");
  const [item] = listed.success.merge_requests;
  assert.ok(item);
  assert.equal(Object.hasOwn(item, "changes_count"), false);
});

test("merge requests can be listed by most recent update first", async () => {
  const { run, sent } = gitlab(ok([]));
  const result = await run(
    call(listMrs, { order_by: "updated_at", page: 2, sort: "desc" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent[0]?.query, {
    order_by: "updated_at",
    page: "2",
    per_page: "20",
    scope: "assigned_to_me",
    sort: "desc",
    state: "opened",
  });
});

test("project issues can be listed by oldest creation first", async () => {
  const { run, sent } = gitlab(ok([]));
  const result = await run(
    call(listIssues, { order_by: "created_at", project: "42", sort: "asc" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent[0]?.query, {
    order_by: "created_at",
    per_page: "20",
    sort: "asc",
    state: "opened",
  });
});

const file = {
  deleted_file: false,
  diff: "",
  new_file: false,
  new_path: "data.csv",
  old_path: "data.csv",
  renamed_file: false,
};

test("merge request diffs flag files omitted for size", async () => {
  const diffs = [{ ...file, collapsed: false, too_large: true }];
  const { run } = gitlab(ok(diffs));
  const result = await run(call(diffMr, mr));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.diffs, diffs);
});

test("commit diffs distinguish collapsed files from files without flags", async () => {
  const diffs = [
    { ...file, collapsed: true, too_large: false },
    {
      ...file,
      a_mode: "100644",
      b_mode: "100755",
      collapsed: null,
      too_large: null,
    },
    { ...file, diff: "@@ -1 +1 @@\n-a\n+b", new_path: "a", old_path: "a" },
  ];
  const { run } = gitlab(({ path }) =>
    path.endsWith("/diff")
      ? ok(diffs)
      : ok({ author_name: "Author", id: "abc", short_id: "abc", title: "Fix" })
  );
  const result = await run(call(viewCommit, { project: "42", sha: "abc" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.diffs, diffs);
});

test("empty merge request diffs keep modes and distinguish withheld files from mode changes", async () => {
  const modes = { a_mode: "100644", b_mode: "100755" };
  const diffs = [
    { ...file, ...modes, collapsed: false, too_large: false },
    { ...file, ...modes, collapsed: true, too_large: false },
    {
      ...file,
      a_mode: null,
      b_mode: "100755",
      collapsed: true,
      new_file: true,
    },
    {
      ...file,
      a_mode: "100644",
      b_mode: null,
      deleted_file: true,
      too_large: true,
    },
    {
      ...file,
      ...modes,
      collapsed: true,
      old_path: "old.csv",
      renamed_file: true,
    },
    file,
  ];
  const { run } = gitlab(ok(diffs));
  const result = await run(call(diffMr, mr));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.diffs, diffs);
});
