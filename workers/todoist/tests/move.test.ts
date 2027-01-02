// Both ends of a move decide whether the person has to approve it.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  describeMoveShared,
  moveSharedTask,
  moveTask,
  NeedsPersonApproval,
  NotWhatWasApproved,
  ServiceRefused,
} from "../src/contracts.ts";
import { approvedCall, ok, standIn, TASK } from "./fixtures.ts";

const move = { id: TASK.id, project_id: "next" };
const shared = {
  ...move,
  project_name: "Original",
  title: TASK.content,
  to_project_name: "Next",
  visibility_now: "restricted",
} as const;

const worker = (sharedProject?: string, visibility = "restricted") =>
  standIn(({ method, path }) => {
    if (method === "POST") {
      return ok({ ...TASK, project_id: "next" });
    }
    if (path.includes("/projects/")) {
      const id = path.split("/").at(-1) ?? "";
      return ok({
        access: { visibility: id === "next" ? visibility : "restricted" },
        id,
        inbox_project: false,
        is_shared: id === sharedProject,
        name: id === "next" ? "Next" : "Original",
      });
    }
    if (path.endsWith("/sections/s1")) {
      return ok({
        description: null,
        id: "s1",
        is_archived: false,
        is_collapsed: false,
        name: "Later",
        project_id: "next",
      });
    }
    return ok(
      path.endsWith("/tasks/parent")
        ? { ...TASK, content: "Parent", id: "parent", project_id: "next" }
        : TASK
    );
  });

test.each([
  { project_id: "next" },
  { section_id: "s1" },
  { parent_id: "parent" },
])("a private move sends only its destination %j", async (destination) => {
  const { run, sent } = worker();
  const result = await run(call(moveTask, { id: TASK.id, ...destination }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.project_id, "next");
  const posts = sent.filter(({ method }) => method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0]?.path, `/api/v1/tasks/${TASK.id}/move`);
  assert.deepEqual(posts[0]?.body, destination);
});

test("a move takes exactly one destination", async () => {
  const { run, sent } = worker();
  const neither = await run(call(moveTask, { id: TASK.id }));
  const both = await run(call(moveTask, { ...move, section_id: "s1" }));
  assert.deepEqual([neither._tag, both._tag], ["Failure", "Failure"]);
  assert.deepEqual(sent, []);
});

test.each([
  [TASK.project_id, { project_id: "next" }],
  ["next", { section_id: "s1" }],
  ["next", { parent_id: "parent" }],
] as const)(
  "a shared project at either end refuses a quiet move (%s)",
  async (project, destination) => {
    const { run, sent } = worker(project);
    const result = await run(call(moveTask, { id: TASK.id, ...destination }));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceRefused
    );
    assert.match(result.failure.message, /move-shared/u);
    assert.ok(sent.every(({ method }) => method === "GET"));
  }
);

test("the shared move asks before reading and rechecks the destination's audience", async () => {
  const { run, sent } = worker("next", "public");
  const denied = await run(call(moveSharedTask, shared));
  assert.ok(
    denied._tag === "Failure" && denied.failure instanceof NeedsPersonApproval
  );
  assert.deepEqual(sent, []);
  const changed = await run(approvedCall(moveSharedTask, shared));
  assert.ok(
    changed._tag === "Failure" && changed.failure instanceof NotWhatWasApproved
  );
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("the approved title, project and section must still match", async () => {
  const { project_id: _project, ...named } = shared;
  const section = { ...named, section_id: "s1", to_name: "Later" };
  const { run, sent } = worker("next");
  const line = await run(call(describeMoveShared, { arguments: section }));
  assert.ok(line._tag === "Success");
  assert.match(line.success.summary, /Buy Milk.*Original.*Next.*Later/u);
  const wrong = await run(
    approvedCall(moveSharedTask, { ...section, to_name: "Now" })
  );
  assert.ok(
    wrong._tag === "Failure" && wrong.failure instanceof NotWhatWasApproved
  );
  const moved = await run(approvedCall(moveSharedTask, section));
  assert.ok(moved._tag === "Success");
  const posts = sent.filter(({ method }) => method === "POST");
  assert.deepEqual(
    posts.map(({ body }) => body),
    [{ section_id: "s1" }]
  );
});
