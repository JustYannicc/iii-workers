// What is done in a shared project is seen by everyone in it: the functions that need no approval
// look whose project it is and refuse a shared one, and the ones beside them run there only once
// the person approved exactly that call. A stand-in for connect and Todoist, no engine.
import assert from "node:assert/strict";

import { refusedWith, wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import {
  closeSharedTask,
  closeTask,
  createComment,
  createSharedComment,
  createSharedTask,
  createTask,
  describeCloseShared,
  describeCommentShared,
  describeCreateShared,
  describeReopenShared,
  describeUpdateShared,
  NeedsPersonApproval,
  reopenSharedTask,
  reopenTask,
  updateSharedTask,
  updateTask,
} from "../src/contracts.ts";
import { createCommentLive } from "../src/projects.ts";
import { todoist } from "../src/service.ts";
import { sharedHandlers } from "../src/shared.ts";
import {
  closeTaskLive,
  createTaskLive,
  reopenTaskLive,
  updateTaskLive,
} from "../src/tasks.ts";

/** What Todoist says of who sees a project. */
interface Seen {
  readonly access?: { readonly visibility: string } | null;
  readonly inbox_project?: boolean;
  readonly is_shared?: boolean;
  readonly public_key?: string;
  readonly workspace_id?: string;
}
// A person's own project as Todoist gives it, its key included.
const OWN: Seen = {
  access: { visibility: "restricted" },
  inbox_project: false,
  is_shared: false,
  public_key: "550e8400-e29b-41d4-a716-446655440000",
};
const { inbox_project: _personal, ...TEAMS } = OWN;
const PROJECTS = new Map<string, Seen>([
  ["inbox", { ...OWN, inbox_project: true }],
  ["mine", OWN],
  ["no-access", { ...OWN, access: null }],
  ["public", { ...OWN, access: { visibility: "public" } }],
  ["shared", { ...OWN, is_shared: true }],
  ["silent", {}],
  ["team", { ...OWN, workspace_id: "w1" }],
  ["team-unnamed", TEAMS],
  ["visible", { ...OWN, access: { visibility: "team" } }],
]);
const OTHERS_SEE = [...PROJECTS.keys()].filter(
  (name) => name !== "inbox" && name !== "mine"
);

const task = (project_id: string) => ({
  added_at: null,
  checked: false,
  completed_at: null,
  content: "Water the plants",
  description: "",
  due: null,
  id: `in-${project_id}`,
  labels: [],
  parent_id: null,
  priority: 1,
  project_id,
  section_id: null,
  updated_at: null,
});
const section = (project_id: string) => ({
  description: null,
  id: `section-${project_id}`,
  is_archived: false,
  is_collapsed: false,
  name: "Ideas",
  project_id,
  section_order: 1,
});

/**
 * Todoist with those projects, a task `in-<project>` and a section `section-<project>` in each, and
 * one of them the Inbox.
 */
const todoistWith =
  (inbox: string) =>
  ({ method, path }: Sent): Answer => {
    const [kind, id = ""] = path.split("/").slice(3);
    if (kind === "user") {
      return { body: { inbox_project_id: inbox }, status: 200 };
    }
    if (method === "GET") {
      const project = id.slice(id.indexOf("-") + 1);
      if (kind === "projects") {
        return {
          body: { id, name: `Project ${id}`, ...PROJECTS.get(id) },
          status: 200,
        };
      }
      return {
        body: kind === "sections" ? section(project) : task(project),
        status: 200,
      };
    }
    if (kind === "comments") {
      return {
        body: { content: "Done", id: "c1", posted_at: null, posted_uid: null },
        status: 200,
      };
    }
    return /\/(?:close|reopen)$/u.test(path)
      ? { body: null, status: 204 }
      : { body: task("mine"), status: 200 };
  };

const gate = new GateStandIn();
const worker = (caller = "test", inbox = "inbox") =>
  withConnect(
    Layer.mergeAll(
      serve(
        createTaskLive,
        updateTaskLive,
        closeTaskLive,
        reopenTaskLive,
        createCommentLive,
        ...sharedHandlers
      ),
      serve(gate.consume)
    ),
    todoistWith(inbox),
    { caller: { worker: caller }, service: todoist.service }
  );
type Run = ReturnType<typeof worker>["run"];

const writes = (sent: readonly Sent[]) =>
  sent.filter(({ method }) => method !== "GET");
/** The status a call was refused with; undefined when it was not refused. */
const statusOf = (
  result:
    | { readonly _tag: "Success" }
    | { readonly _tag: "Failure"; readonly failure: { readonly _tag: string } }
) =>
  result._tag === "Failure" ? refusedWith(result.failure)?.status : undefined;

/** Every way to name a place, for each function that needs no approval. */
const everyWay = async (run: Run, project: string) => {
  const id = `in-${project}`;
  return [
    await run(call(createTask, { content: "x", project_id: project })),
    await run(
      call(createTask, { content: "x", section_id: `section-${project}` })
    ),
    await run(call(createTask, { content: "x", parent_id: id })),
    await run(call(updateTask, { content: "x", id })),
    await run(call(closeTask, { id })),
    await run(call(reopenTask, { id })),
    await run(call(createComment, { content: "Done", project_id: project })),
    await run(call(createComment, { content: "Done", task_id: id })),
  ];
};

test.each(OTHERS_SEE)(
  "nothing is done in a project others may see: %s",
  async (project) => {
    const { run, sent } = worker();
    const results = await everyWay(run, project);
    assert.deepEqual(
      results.map(statusOf),
      results.map(() => 403)
    );
    assert.deepEqual(writes(sent), []);
  }
);

test("a project only the person sees takes every change", async () => {
  const project = "mine";
  const { run, sent } = worker();
  const results = await everyWay(run, project);
  assert.deepEqual(
    results.map(({ _tag }) => _tag),
    results.map(() => "Success")
  );
  const id = `in-${project}`;
  assert.deepEqual(
    writes(sent).map(({ path }) => path),
    [
      "/api/v1/tasks",
      "/api/v1/tasks",
      "/api/v1/tasks",
      `/api/v1/tasks/${id}`,
      `/api/v1/tasks/${id}/close`,
      `/api/v1/tasks/${id}/reopen`,
      "/api/v1/comments",
      "/api/v1/comments",
    ]
  );
});

test("a shared place is refused beside one of the person's own", async () => {
  const { run, sent } = worker();
  const results = [
    await run(
      call(createTask, {
        content: "x",
        project_id: "mine",
        section_id: "section-shared",
      })
    ),
    await run(
      call(createTask, {
        content: "x",
        parent_id: "in-shared",
        project_id: "mine",
      })
    ),
  ];
  assert.deepEqual(results.map(statusOf), [403, 403]);
  assert.deepEqual(writes(sent), []);
});

test("a refusal names the function that asks, and nothing of the project's", async () => {
  const { run } = worker();
  const result = await run(call(closeTask, { id: "in-shared" }));
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /todoist::tasks::close-shared/u);
  assert.doesNotMatch(result.failure.message, /Project shared|Water/u);
});

test("a new task without a place goes to the Inbox, looked at and named", async () => {
  const { run, sent } = worker();
  await run(call(createTask, { content: "x" }));
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v1/user",
    "GET /api/v1/projects/inbox",
    "POST /api/v1/tasks",
  ]);
  assert.deepEqual(sent.at(-1)?.body, { content: "x", project_id: "inbox" });
});

test("an Inbox others may see is refused like any project", async () => {
  const { run, sent } = worker("test", "shared");
  const result = await run(call(createTask, { content: "x" }));
  assert.equal(statusOf(result), 403);
  assert.deepEqual(writes(sent), []);
});

test("a comment names one place, never both or none, and a day is a day", async () => {
  const { run, sent } = worker();
  const results = [
    await run(call(createComment, { content: "x" })),
    await run(
      call(createComment, {
        content: "x",
        project_id: "mine",
        task_id: "in-shared",
      })
    ),
    await run(
      call(createTask, {
        content: "x",
        due_date: "2026-12-24; priority 1; labels none",
        project_id: "mine",
      })
    ),
  ];
  assert.deepEqual(
    results.map(({ _tag }) => _tag),
    ["Failure", "Failure", "Failure"]
  );
  assert.deepEqual(sent, []);
});

const fromSession = { metadata: { __harness_session: "s_1" } };
const id = "in-shared";
const title = "Water the plants";
const project_name = "Project shared";
const NEW = { content: "Buy soil", project_id: "shared", project_name };
const ONE = { id, project_name, title };
const CHANGE = { ...ONE, content: "Water all plants" };
const NOTE = { content: "Done", project_name, task_id: id, title };
const PROJECT_NOTE = { content: "Done", project_id: "shared", project_name };

/** Every function that asks, called as the agent harness releases a held call. */
const everyShared = async (run: Run) => [
  await run(call(createSharedTask, NEW, fromSession)),
  await run(call(updateSharedTask, CHANGE, fromSession)),
  await run(call(closeSharedTask, ONE, fromSession)),
  await run(call(reopenSharedTask, ONE, fromSession)),
  await run(call(createSharedComment, NOTE, fromSession)),
  await run(call(createSharedComment, PROJECT_NOTE, fromSession)),
];

test("without the person's approval nothing is even looked at", async () => {
  gate.clear();
  const { run, sent } = worker("harness");
  for (const result of await everyShared(run)) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
    );
  }
  assert.deepEqual(sent, []);
});

test("approved, each is done in the shared project, without what only the person reads", async () => {
  gate.clear();
  gate.allow(createSharedTask, NEW, "s_1");
  gate.allow(updateSharedTask, CHANGE, "s_1");
  gate.allow(closeSharedTask, ONE, "s_1");
  gate.allow(reopenSharedTask, ONE, "s_1");
  gate.allow(createSharedComment, NOTE, "s_1");
  gate.allow(createSharedComment, PROJECT_NOTE, "s_1");
  const { run, sent } = worker("harness");
  const results = await everyShared(run);
  assert.deepEqual(
    results.map(({ _tag }) => _tag),
    results.map(() => "Success")
  );
  assert.deepEqual(
    writes(sent).map(({ body, path }) => [path, body]),
    [
      ["/api/v1/tasks", { content: "Buy soil", project_id: "shared" }],
      [`/api/v1/tasks/${id}`, { content: "Water all plants" }],
      [`/api/v1/tasks/${id}/close`, undefined],
      [`/api/v1/tasks/${id}/reopen`, undefined],
      ["/api/v1/comments", { content: "Done", task_id: id }],
      ["/api/v1/comments", { content: "Done", project_id: "shared" }],
    ]
  );
});

/** Each function that asks, called with a title or a name that is not Todoist's, all approved. */
const misnamed = async (
  run: Run,
  wrong: { readonly project_name?: string; readonly title?: string }
) => {
  const calls = {
    change: { ...CHANGE, ...wrong },
    note: { ...NOTE, ...wrong },
    one: { ...ONE, ...wrong },
  };
  gate.allow(updateSharedTask, calls.change, "s_1");
  gate.allow(createSharedComment, calls.note, "s_1");
  gate.allow(closeSharedTask, calls.one, "s_1");
  gate.allow(reopenSharedTask, calls.one, "s_1");
  return [
    await run(call(updateSharedTask, calls.change, fromSession)),
    await run(call(createSharedComment, calls.note, fromSession)),
    await run(call(closeSharedTask, calls.one, fromSession)),
    await run(call(reopenSharedTask, calls.one, fromSession)),
  ];
};

test.each([{ title: "Something harmless" }, { project_name: "My own" }])(
  "a task under another title or project than the approved one is left alone: %o",
  async (wrong) => {
    gate.clear();
    const { run, sent } = worker("harness");
    const results = await misnamed(run, wrong);
    assert.deepEqual(results.map(statusOf), [409, 409, 409, 409]);
    assert.deepEqual(writes(sent), []);
  }
);

test("a new task or comment lands only in the project whose name was approved", async () => {
  gate.clear();
  const { run, sent } = worker("harness");
  const elsewhere = { ...NEW, section_id: "section-mine" };
  const renamed = { ...NEW, project_name: "My own" };
  const note = { ...PROJECT_NOTE, project_name: "My own" };
  gate.allow(createSharedTask, elsewhere, "s_1");
  gate.allow(createSharedTask, renamed, "s_1");
  gate.allow(createSharedComment, note, "s_1");
  const results = [
    await run(call(createSharedTask, elsewhere, fromSession)),
    await run(call(createSharedTask, renamed, fromSession)),
    await run(call(createSharedComment, note, fromSession)),
  ];
  assert.deepEqual(results.map(statusOf), [409, 409, 409]);
  assert.deepEqual(writes(sent), []);
});

test("the person approving a call reads the project, the account, the title and what changes", async () => {
  const { run } = worker();
  const lines = [
    await run(
      call(describeCreateShared, {
        arguments: { ...NEW, due_string: "tomorrow", labels: ["home"] },
      })
    ),
    await run(
      call(describeUpdateShared, {
        arguments: {
          ...CHANGE,
          account: "work",
          due_date: "2026-12-24",
          labels: [],
        },
      })
    ),
    await run(call(describeCloseShared, { arguments: ONE })),
    await run(call(describeReopenShared, { arguments: ONE })),
    await run(call(describeCommentShared, { arguments: NOTE })),
    await run(call(describeCommentShared, { arguments: PROJECT_NOTE })),
  ];
  const place = 'In the shared Todoist project "Project shared"';
  assert.deepEqual(
    lines.map((line) => line._tag === "Success" && line.success.summary),
    [
      `${place}, default account: add the task "Buy soil"; due "tomorrow"; labels "home"`,
      `${place}, account "work": change the task "Water the plants" to title "Water all plants"; due 2026-12-24; labels none`,
      `${place}, default account: complete the task "Water the plants"`,
      `${place}, default account: reopen the task "Water the plants"`,
      `${place}, default account: comment on the task "Water the plants": "Done"`,
      `${place}, default account: comment on the project: "Done"`,
    ]
  );
});

/** Where the gate cuts the line. */
const SHOWN = 256;

test.each([
  ["control characters", "\u0001".repeat(300)],
  ["one letter under many accents", `a${"\u0301".repeat(300)}`],
  ["quotes", '"; account "other'.repeat(20)],
  ["characters that turn the line round", "\u202E".repeat(300)],
])(
  "no text pushes the project, the account or the task out of the line: %s",
  async (_what, long) => {
    const { run } = worker();
    const line = await run(
      call(describeUpdateShared, {
        arguments: {
          ...CHANGE,
          account: "work",
          project_name: long,
          title: long,
        },
      })
    );
    assert.ok(line._tag === "Success");
    const { summary } = line.success;
    const quotes = String.raw`"(?:[^"\\]|\\.)*…"`;
    assert.match(
      summary.slice(0, SHOWN),
      new RegExp(
        `^In the shared Todoist project ${quotes}, account "work": change the task ${quotes} to title "Water all plants"`,
        "u"
      )
    );
    assert.doesNotMatch(summary, /[\p{Cc}\u202E]/u);
  }
);
