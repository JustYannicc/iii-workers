import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { listIssueNotes } from "../src/contracts.ts";
import { gitlab, ok, user } from "./fixtures.ts";

const issue = { iid: 7, project: "42" };
const notes = [false, true, false, false, true, false].map((system, id) => ({
  author: user,
  body: system ? "changed the title" : "comment",
  created_at: `2026-01-01T00:00:0${id}.000Z`,
  id: id + 1,
  system,
}));

test("newest comments page back through mixed notes without skipping older comments", async () => {
  const { run, sent } = gitlab(({ query }) => {
    const rows =
      query?.activity_filter === "only_comments"
        ? notes.filter((row) => !row.system)
        : notes;
    const ordered = query?.sort === "desc" ? rows.toReversed() : rows;
    if (query?.page !== undefined) {
      const start = (Number(query.page) - 1) * 2;
      return ok(ordered.slice(start, start + 2));
    }
    return {
      ...ok(ordered.slice(0, 2)),
      headers: { Link: '</notes?page=2>; rel="next"' },
    };
  });
  const input = {
    ...issue,
    activity_filter: "only_comments",
    per_page: 2,
    sort: "desc",
  } as const;
  const latest = await run(call(listIssueNotes, input));
  assert.ok(latest._tag === "Success");
  assert.deepEqual(
    latest.success.notes.map(({ id }) => id),
    [6, 4]
  );
  assert.equal(latest.success.next_page, 2);
  const older = await run(
    call(listIssueNotes, { ...input, page: latest.success.next_page })
  );
  assert.ok(older._tag === "Success");
  assert.deepEqual(
    older.success.notes.map(({ id }) => id),
    [3, 1]
  );
  assert.equal(older.success.next_page, 3);
  const last = await run(
    call(listIssueNotes, { ...input, page: older.success.next_page })
  );
  assert.ok(last._tag === "Success");
  assert.deepEqual(last.success, { next_page: null, notes: [] });
  const query = {
    activity_filter: "only_comments",
    order_by: "created_at",
    per_page: "2",
    sort: "desc",
  };
  assert.deepEqual(
    sent.map((request) => request.query),
    [query, { ...query, page: "2" }, { ...query, page: "3" }]
  );
});

test("the default keeps mixed notes and activity alone still defaults to oldest first", async () => {
  const { run, sent } = gitlab(({ query }) =>
    ok(
      query?.activity_filter === "only_activity"
        ? notes.filter((row) => row.system)
        : notes
    )
  );
  const all = await run(call(listIssueNotes, issue));
  assert.ok(all._tag === "Success");
  assert.deepEqual(
    all.success.notes.map(({ id, system }) => [id, system]),
    notes.map(({ id, system }) => [id, system])
  );
  const activity = await run(
    call(listIssueNotes, { ...issue, activity_filter: "only_activity" })
  );
  assert.ok(activity._tag === "Success");
  assert.deepEqual(
    activity.success.notes.map(({ id }) => id),
    [2, 5]
  );
  assert.deepEqual(sent[1]?.query, {
    activity_filter: "only_activity",
    order_by: "created_at",
    per_page: "20",
    sort: "asc",
  });
});
