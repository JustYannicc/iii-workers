// The functions on a test worker, with a stand-in for connect::request beside them: what they
// ask connect for, and what they make of its answer. No engine and no Todoist.
import assert from "node:assert/strict";

import { refusedWith, withConnect as connectStandIn } from "connect/testing";
import type { Answer } from "connect/testing";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import {
  closeTask,
  createTask,
  deleteTask,
  getTask,
  listTasks,
  reopenTask,
  ServiceRefused,
} from "../src/contracts.ts";
import {
  closeTaskLive,
  createTaskLive,
  deleteTaskLive,
  getTaskLive,
  listTasksLive,
  reopenTaskLive,
} from "../src/tasks.ts";

const TASK = {
  added_at: "2026-12-04T10:00:00Z",
  checked: false,
  completed_at: null,
  content: "Water the plants",
  description: "",
  due: { date: "2026-12-05", is_recurring: false, string: "tomorrow" },
  id: "t1",
  labels: ["home"],
  parent_id: null,
  priority: 1,
  project_id: "p1",
  section_id: null,
  updated_at: null,
  user_id: "not part of the contract",
};

const withConnect = (answer: Answer) =>
  connectStandIn(
    serve(
      listTasksLive,
      createTaskLive,
      getTaskLive,
      closeTaskLive,
      reopenTaskLive,
      deleteTaskLive
    ),
    answer
  );

test("listing tasks asks connect for the account's tasks and keeps the contract's fields", async () => {
  const { run, sent } = withConnect({
    body: { next_cursor: "c2", results: [TASK] },
    status: 200,
  });
  const result = await run(
    call(listTasks, { account: "work", limit: 10, project_id: "p1" })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/api/v1/tasks",
      query: { limit: "10", project_id: "p1" },
      service: "todoist",
    },
  ]);
  const { user_id: _dropped, ...task } = TASK;
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { next_cursor: "c2", tasks: [task] });
});

test("a filter goes to Todoist's filter endpoint, and no account means the default one", async () => {
  const { run, sent } = withConnect({
    body: { next_cursor: null, results: [] },
    status: 200,
  });
  await run(call(listTasks, { filter: "today | overdue" }));
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: "/api/v1/tasks/filter",
      query: { query: "today | overdue" },
      service: "todoist",
    },
  ]);
});

test("creating a task sends only the fields that were given", async () => {
  const { run, sent } = withConnect({ body: TASK, status: 200 });
  await run(
    call(createTask, { content: "Water the plants", due_string: "tomorrow" })
  );
  assert.deepEqual(sent, [
    {
      body: { content: "Water the plants", due_string: "tomorrow" },
      method: "POST",
      path: "/api/v1/tasks",
      service: "todoist",
    },
  ]);
});

test("an answer Todoist refuses reaches the caller as a typed failure with its status", async () => {
  const { run } = withConnect({
    body: { error: "Task not found" },
    status: 404,
  });
  const result = await run(call(listTasks, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  // Its status in connect's words, never "Task not found" as the service said it.
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 404,
  });
  assert.ok(!result.failure.message.includes("Task not found"));
});

test("an id that is not an id never becomes part of the address", async () => {
  const { run, sent } = withConnect({ body: TASK, status: 200 });
  const result = await run(call(getTask, { id: ".." }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

for (const [name, contract, method, path] of [
  ["closing", closeTask, "POST", "/api/v1/tasks/t1/close"],
  ["reopening", reopenTask, "POST", "/api/v1/tasks/t1/reopen"],
  ["deleting", deleteTask, "DELETE", "/api/v1/tasks/t1"],
] as const) {
  test(`${name} a task sends ${method} ${path} and hands its id back`, async () => {
    const { run, sent } = withConnect({ body: null, status: 204 });
    const result = await run(call(contract, { id: "t1" }));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, { id: "t1" });
    assert.deepEqual(
      sent.map((one) => [one.method, one.path]),
      [[method, path]]
    );
  });
}
