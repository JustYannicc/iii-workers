// The functions on a test worker, with a stand-in for connect::request beside them: what they
// ask connect for, and what they make of its answer. No engine and no Todoist.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { request } from "signalbox-connect/contracts";

import {
  createTask,
  getTask,
  listTasks,
  TodoistRefused,
} from "../src/contracts.ts";
import { createTaskLive, getTaskLive, listTasksLive } from "../src/tasks.ts";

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

/** Run a call against the worker, with connect answering every request the same way. */
const withConnect = (answer: { status: number; body: unknown }) => {
  const sent: (typeof request.input.Type)[] = [];
  const worker = serve(
    listTasksLive,
    createTaskLive,
    getTaskLive,
    implement(request, (input) =>
      Effect.sync(() => {
        sent.push(input);
        return { account: input.account ?? "work", ...answer };
      })
    )
  ).pipe(Layer.provideMerge(testLayer()));
  return {
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(worker))
      ),
    sent,
  };
};

await test("listing tasks asks connect for the account's tasks and keeps the contract's fields", async () => {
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

await test("a filter goes to Todoist's filter endpoint, and no account means the default one", async () => {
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

await test("creating a task sends only the fields that were given", async () => {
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

await test("an answer Todoist refuses reaches the caller as a typed failure with its reason", async () => {
  const { run } = withConnect({
    body: { error: "Task not found" },
    status: 404,
  });
  const result = await run(call(listTasks, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof TodoistRefused
  );
  assert.equal(
    result.failure.message,
    "Todoist answered HTTP 404: Task not found"
  );
});

await test("an id that is not an id never becomes part of the address", async () => {
  const { run, sent } = withConnect({ body: TASK, status: 200 });
  const result = await run(call(getTask, { id: ".." }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});
