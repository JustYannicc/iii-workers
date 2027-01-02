// The functions on a test worker, with a stand-in for connect::request beside them: what they
// ask connect for, and what they make of its answer. No engine and no Todoist.
import assert from "node:assert/strict";

import { refusedWith, withConnect as connectStandIn } from "connect/testing";
import type { Answer, Sent, StandInOptions } from "connect/testing";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import {
  createTask,
  getTask,
  listTasks,
  ServiceRefused,
  updateTask,
} from "../src/contracts.ts";
import {
  createTaskLive,
  getTaskLive,
  listTasksLive,
  updateTaskLive,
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

const withConnect = (
  answer: Answer | ((sent: Sent) => Answer),
  options: StandInOptions = {}
) =>
  connectStandIn(
    serve(listTasksLive, createTaskLive, getTaskLive, updateTaskLive),
    answer,
    options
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
  assert.deepEqual(result.success, {
    next_cursor: "c2",
    tasks: [{ ...task, url: "https://app.todoist.com/app/task/t1" }],
  });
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
  const { run, sent } = withConnect(({ method }) => ({
    body:
      method === "POST"
        ? TASK
        : {
            access: { visibility: "restricted" },
            id: "p1",
            inbox_project: false,
            is_shared: false,
            name: "Home",
          },
    status: 200,
  }));
  await run(
    call(createTask, {
      content: "Water the plants",
      due_string: "tomorrow",
      project_id: "p1",
    })
  );
  assert.deepEqual(sent.at(-1), {
    body: {
      content: "Water the plants",
      due_string: "tomorrow",
      project_id: "p1",
    },
    method: "POST",
    path: "/api/v1/tasks",
    service: "todoist",
  });
});

test("changing a task's words hands the old ones back, empty ones too", async () => {
  const { run, sent } = withConnect({ body: TASK, status: 200 });
  const result = await run(
    call(updateTask, { content: "Water them", description: "All", id: "t1" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, {
    content: "Water the plants",
    description: "",
  });
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET", "POST"]
  );
});

test("changing a task's labels or its date hands the whole list and the old date back", async () => {
  const { run } = withConnect({ body: TASK, status: 200 });
  const labelled = await run(call(updateTask, { id: "t1", labels: [] }));
  const moved = await run(
    call(updateTask, { due_date: "2026-12-24", id: "t1" })
  );
  assert.ok(labelled._tag === "Success" && moved._tag === "Success");
  assert.deepEqual(labelled.success.before, { labels: ["home"] });
  assert.deepEqual(moved.success.before, { due: TASK.due });
});

test("changing a task's priority hands the old one back, and nothing that stayed", async () => {
  const { run, sent } = withConnect({ body: TASK, status: 200 });
  const result = await run(call(updateTask, { id: "t1", priority: 4 }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, { priority: 1 });
  assert.deepEqual(
    sent.map(({ body, method }) => [method, body]),
    [
      ["GET", undefined],
      ["POST", { priority: 4 }],
    ]
  );
});

test.each([
  ["2026-12-24", { due_date: "2026-12-24" }],
  ["2026-12-24T09:00:00", { due_datetime: "2026-12-24T09:00:00" }],
  // As Todoist writes a time in its own answers, which is what a caller gives back.
  [
    "2016-12-06T13:00:00.000000Z",
    { due_datetime: "2016-12-06T13:00:00.000000Z" },
  ],
])(
  "the date %s goes out in the field Todoist has for it",
  async (due_date, body) => {
    const { run, sent } = withConnect({ body: TASK, status: 200 });
    await run(call(updateTask, { due_date, id: "t1" }));
    await run(call(createTask, { content: "Water them", due_date }));
    assert.deepEqual(
      sent.filter(({ method }) => method === "POST").map((one) => one.body),
      [body, { content: "Water them", ...body }]
    );
  }
);

test("a task that was not due says so, and is made so again with no date", async () => {
  const { run, sent } = withConnect({
    body: { ...TASK, due: null },
    status: 200,
  });
  const result = await run(
    call(updateTask, { due_string: "tomorrow", id: "t1" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, { due: null });
  const back = await run(call(updateTask, { due_string: "no date", id: "t1" }));
  assert.ok(back._tag === "Success", JSON.stringify(back));
  assert.equal(back.success.due, null);
  assert.deepEqual(sent.at(-1)?.body, { due_string: "no date" });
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

test.each([
  ["nobody", { responsible_uid: null }, undefined],
  ["Todoist not saying", {}, undefined],
  ["someone", { responsible_uid: "u-jane" }, "u-jane"],
])(
  "a new task that Todoist gives to %s: the answer and the log say whom",
  async (_, held, given_to) => {
    const events: string[] = [];
    const { run } = withConnect(
      { body: { ...TASK, ...held }, status: 200 },
      {
        onEvent: (event) => {
          events.push(JSON.stringify(event));
        },
      }
    );
    const result = await run(call(createTask, { content: "Call +Jane" }));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.given_to, given_to);
    assert.equal(
      events.some((event) => event.includes("given_to_someone")),
      given_to !== undefined
    );
    // Whose id it is stays out of the log.
    assert.ok(events.length > 0);
    assert.doesNotMatch(events.join("\n"), /u-jane/u);
  }
);

test.each([
  ["had it before", "u-jane", undefined],
  ["got it with this change", null, "u-jane"],
  ["took it from somebody else", "u-ben", "u-jane"],
])("a changed task whose holder %s", async (_, before, given_to) => {
  const events: string[] = [];
  const { run } = withConnect(
    ({ method }) => ({
      body: {
        ...TASK,
        responsible_uid: method === "GET" ? before : "u-jane",
      },
      status: 200,
    }),
    {
      onEvent: (event) => {
        events.push(JSON.stringify(event));
      },
    }
  );
  const result = await run(
    call(updateTask, { content: "Call +Jane", id: "t1" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.given_to, given_to);
  assert.ok(events.length > 0);
  assert.equal(
    events.some((event) => event.includes("given_to_someone")),
    given_to !== undefined
  );
  assert.doesNotMatch(events.join("\n"), /u-jane|u-ben/u);
});

test("a task keeps who has it, its deadline and duration and a link without its title", async () => {
  const details = {
    deadline: { date: "2026-12-12", lang: "en" },
    duration: { amount: 30, unit: "minute" },
    responsible_uid: "u1",
  };
  const { run } = withConnect({ body: { ...TASK, ...details }, status: 200 });
  const result = await run(call(getTask, { id: TASK.id }));
  assert.ok(result._tag === "Success");
  const { user_id: _dropped, ...task } = TASK;
  assert.deepEqual(result.success, {
    ...task,
    ...details,
    url: "https://app.todoist.com/app/task/t1",
  });
});

test("a rejected filter suggests checking it without quoting it", async () => {
  const { run } = withConnect({ body: "private query", status: 400 });
  const result = await run(call(listTasks, { filter: "private query" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.match(result.failure.message, /filter/u);
  assert.doesNotMatch(result.failure.message, /private query/u);
});
