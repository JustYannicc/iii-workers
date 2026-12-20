import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { listMrCommits, UnexpectedAnswer } from "../src/contracts.ts";
import { gitlab, ok } from "./fixtures.ts";

const mr = { iid: 12, project: "42" };
const commit = {
  author_name: "Ada",
  id: "abc123",
  short_id: "abc",
  title: "Fix",
};
const date = "2026-12-02T10:15:00Z";
const earlier = "2026-12-01T12:00:00Z";

test("MR commits keep their commit date and fall back to GitLab's created_at", async () => {
  const { run } = gitlab(
    ok([
      { ...commit, committed_date: date, created_at: earlier },
      { ...commit, committed_date: date, created_at: 42 },
      { ...commit, created_at: earlier },
      { ...commit, committed_date: null, created_at: earlier },
      { ...commit, committed_date: "  ", created_at: earlier },
    ])
  );
  const result = await run(call(listMrCommits, mr));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.commits,
    [date, date, earlier, earlier, earlier].map((committed_date) => ({
      ...commit,
      committed_date,
    }))
  );
});

test.each([
  {},
  { committed_date: "  ", created_at: "" },
  { committed_date: null, created_at: null },
  { committed_date: null, created_at: 42 },
])(
  "one undated MR commit fails the page even when its author date is known (%j)",
  async (dates) => {
    const { run } = gitlab(
      ok([
        { ...commit, committed_date: date },
        { ...commit, authored_date: earlier, ...dates },
      ])
    );
    const result = await run(call(listMrCommits, mr));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
    );
  }
);
