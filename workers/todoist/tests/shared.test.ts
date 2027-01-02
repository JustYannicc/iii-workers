// Who hears of a change in a shared project. Adding and changing a task tells nobody, so it runs.
// Commenting does, and completing or reopening may: those look first and refuse, and the ones beside
// them run only once the person approved exactly that call. A stand-in for connect and Todoist.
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
  createTask,
  describeCloseShared,
  describeCommentShared,
  describeReopenShared,
  NeedsPersonApproval,
  NotWhatWasApproved,
  reopenSharedTask,
  reopenTask,
  updateTask,
} from "../src/contracts.ts";
import { createCommentLive } from "../src/projects.ts";
import { todoist } from "../src/service.ts";
import type { Task } from "../src/shapes.ts";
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

const ME = "u-me";
/** What Todoist says of whose a task is; what is left out here is left out there. */
interface Whose {
  readonly added_by_uid?: string | null;
  readonly assigned_by_uid?: string | null;
  readonly parent_id?: string | null;
  readonly responsible_uid?: string | null;
}
const MINE: Whose = {
  added_by_uid: ME,
  assigned_by_uid: null,
  parent_id: null,
  responsible_uid: null,
};

const task = (project_id: string, whose: Whose = MINE) => ({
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
  ...whose,
});
/** What a test's Todoist says beside its projects. */
interface Said {
  /** When the tasks are due; not at all unless said. */
  readonly due?: (typeof Task.Type)["due"];
  /** The status `/api/v1/user` answers with. */
  readonly me?: number;
  /** Where a list of sub-tasks goes on; null at its end. */
  readonly more?: string | null;
  readonly subtasks?: readonly { readonly id: string }[];
  readonly whose?: Whose;
}

/** Todoist with those projects and a task `in-<project>` in each. */
const todoistWith =
  ({ due, me = 200, more = null, subtasks = [], whose }: Said) =>
  ({ method, path }: Sent): Answer => {
    const [kind, id = ""] = path.split("/").slice(3);
    if (kind === "user") {
      return { body: { id: ME }, status: me };
    }
    if (method === "GET" && kind === "projects") {
      return {
        body: { id, name: `Project ${id}`, ...PROJECTS.get(id) },
        status: 200,
      };
    }
    if (method === "GET") {
      return {
        body:
          id === ""
            ? { next_cursor: more, results: subtasks }
            : {
                ...task(id.slice(id.indexOf("-") + 1), whose),
                due: due ?? null,
              },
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
const worker = (caller = "test", said: Said = {}) =>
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
    todoistWith(said),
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

/** The approval's own functions aside, every call that may tell somebody: two of them comments. */
const telling = async (run: Run, project: string) => {
  const id = `in-${project}`;
  return [
    await run(call(createComment, { content: "Done", project_id: project })),
    await run(call(createComment, { content: "Done", task_id: id })),
    await run(call(closeTask, { id })),
    await run(call(reopenTask, { id })),
  ];
};
const THEIRS: Whose = { ...MINE, assigned_by_uid: "u-else" };

test.each(OTHERS_SEE)(
  "in a project others may see, nothing that tells somebody is done: %s",
  async (project) => {
    const { run, sent } = worker("test", { whose: THEIRS });
    const results = await telling(run, project);
    assert.deepEqual(results.map(statusOf), [403, 403, 403, 403]);
    assert.deepEqual(writes(sent), []);
  }
);

test("in a project only the person sees, everything runs, whoever a task names", async () => {
  const { run, sent } = worker("test", { whose: THEIRS });
  const results = await telling(run, "mine");
  assert.deepEqual(
    results.map(({ _tag }) => _tag),
    results.map(() => "Success")
  );
  assert.deepEqual(writes(sent).map(wentTo), [
    "POST /api/v1/comments",
    "POST /api/v1/comments",
    "POST /api/v1/tasks/in-mine/close",
    "POST /api/v1/tasks/in-mine/reopen",
  ]);
});

test("adding and changing a task runs in a shared project too, and looks only at the words it replaces", async () => {
  const { run, sent } = worker();
  const results = [
    await run(call(createTask, { content: "x", project_id: "shared" })),
    await run(call(createTask, { content: "x", parent_id: "in-shared" })),
    await run(call(createTask, { content: "x" })),
    await run(call(updateTask, { content: "x", id: "in-shared" })),
  ];
  assert.deepEqual(
    results.map(({ _tag }) => _tag),
    results.map(() => "Success")
  );
  assert.deepEqual(
    sent.map((one) => [wentTo(one), one.body]),
    [
      ["POST /api/v1/tasks", { content: "x", project_id: "shared" }],
      ["POST /api/v1/tasks", { content: "x", parent_id: "in-shared" }],
      ["POST /api/v1/tasks", { content: "x" }],
      ["GET /api/v1/tasks/in-shared", undefined],
      ["POST /api/v1/tasks/in-shared", { content: "x" }],
    ]
  );
});

/** Completing and reopening the shared project's task. */
const both = async (run: Run) => [
  statusOf(await run(call(closeTask, { id: "in-shared" }))),
  statusOf(await run(call(reopenTask, { id: "in-shared" }))),
];

test.each([
  ["nobody", MINE],
  ["the person", { ...MINE, assigned_by_uid: ME, responsible_uid: ME }],
])(
  "the person's own task in a shared project is completed and reopened, assigned to %s",
  async (_who, whose) => {
    const { run, sent } = worker("test", { whose });
    assert.deepEqual(await both(run), [undefined, undefined]);
    assert.deepEqual(writes(sent).map(wentTo), [
      "POST /api/v1/tasks/in-shared/close",
      "POST /api/v1/tasks/in-shared/reopen",
    ]);
  }
);

const { added_by_uid: _by, ...NO_MAKER } = MINE;
const { assigned_by_uid: _from, ...NO_ASSIGNER } = MINE;
const { responsible_uid: _to, ...NO_ASSIGNEE } = MINE;

test.each<[string, Said]>([
  ["somebody else made it", { whose: { ...MINE, added_by_uid: "u-else" } }],
  ["its maker is unknown", { whose: { ...MINE, added_by_uid: null } }],
  ["somebody else assigned it", { whose: THEIRS }],
  ["somebody else has it", { whose: { ...MINE, responsible_uid: "u-else" } }],
  ["its maker is left out", { whose: NO_MAKER }],
  ["who assigned it is left out", { whose: NO_ASSIGNER }],
  ["who has it is left out", { whose: NO_ASSIGNEE }],
])(
  "a task in a shared project is neither completed nor reopened when %s",
  async (_why, said) => {
    const { run, sent } = worker("test", said);
    assert.deepEqual(await both(run), [403, 403]);
    assert.deepEqual(writes(sent), []);
  }
);

test("nothing is done when Todoist does not say who the person is", async () => {
  const { run, sent } = worker("test", { me: 503 });
  for (const refused of [
    await run(call(closeTask, { id: "in-shared" })),
    await run(call(reopenTask, { id: "in-shared" })),
  ]) {
    assert.equal(refused._tag, "Failure");
  }
  assert.deepEqual(writes(sent), []);
});

test("completing takes sub-tasks along and reopening the tasks above, so both count as somebody else's", async () => {
  const over = worker("test", { subtasks: [{ id: "under" }] });
  assert.deepEqual(await both(over.run), [403, undefined]);
  const cut = worker("test", { more: "c2" });
  assert.deepEqual(await both(cut.run), [403, undefined]);
  const under = worker("test", { whose: { ...MINE, parent_id: "above" } });
  assert.deepEqual(await both(under.run), [undefined, 403]);
});

test("a refusal names the function that asks, and nothing of the project's", async () => {
  const { run } = worker("test", { whose: THEIRS });
  const result = await run(call(closeTask, { id: "in-shared" }));
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /todoist::tasks::close-shared/u);
  assert.match(result.failure.message, /in Todoist/u);
  assert.doesNotMatch(result.failure.message, /Project shared|Water|u-else/u);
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
const ONE = { id, project_name, title };
const NOTE = {
  content: "Done",
  project_name,
  task_id: id,
  title,
  visibility_now: "restricted",
} as const;
const PROJECT_NOTE = {
  content: "Done",
  project_id: "shared",
  project_name,
  visibility_now: "restricted",
} as const;

/** Every function that asks, called as the agent harness releases a held call. */
const everyShared = async (run: Run) => [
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
      [`/api/v1/tasks/${id}/close`, undefined],
      [`/api/v1/tasks/${id}/reopen`, undefined],
      ["/api/v1/comments", { content: "Done", task_id: id }],
      ["/api/v1/comments", { content: "Done", project_id: "shared" }],
    ]
  );
});

const FRIDAYS = {
  date: "2026-12-25",
  is_recurring: true,
  string: "every friday",
  timezone: null,
};

test.each([
  ["repeats moves on, and its old date comes back", FRIDAYS, { due: FRIDAYS }],
  [
    "does not repeat is reopened to undo it, so nothing comes back",
    { ...FRIDAYS, is_recurring: false },
    undefined,
  ],
  ["is not due has none to give back", undefined, undefined],
])("a completed task that %s", async (_which, due, before) => {
  gate.clear();
  gate.allow(closeSharedTask, ONE, "s_1");
  const { run } = worker("harness", due === undefined ? {} : { due });
  for (const result of [
    await run(call(closeTask, { id: "in-mine" })),
    await run(call(closeTask, { id })),
    await run(call(closeSharedTask, ONE, fromSession)),
  ]) {
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.before, before);
  }
});

/** Each function that asks, called with a title or a name that is not Todoist's, all approved. */
const misnamed = async (
  run: Run,
  wrong: { readonly project_name?: string; readonly title?: string }
) => {
  const calls = {
    note: { ...NOTE, ...wrong },
    one: { ...ONE, ...wrong },
  };
  gate.allow(createSharedComment, calls.note, "s_1");
  gate.allow(closeSharedTask, calls.one, "s_1");
  gate.allow(reopenSharedTask, calls.one, "s_1");
  return [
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
    assert.deepEqual(results.map(statusOf), [409, 409, 409]);
    assert.deepEqual(writes(sent), []);
  }
);

test("a comment lands only in the project whose name was approved", async () => {
  gate.clear();
  const { run, sent } = worker("harness");
  const note = { ...PROJECT_NOTE, project_name: "My own" };
  gate.allow(createSharedComment, note, "s_1");
  const result = await run(call(createSharedComment, note, fromSession));
  assert.equal(statusOf(result), 409);
  assert.deepEqual(writes(sent), []);
});

test.each([
  [
    "public",
    "public",
    "ANYONE with its link may read it; those in it may be told",
  ],
  ["shared", "restricted", "Those in it can read it and may be told"],
  [
    "visible",
    "team",
    "Everyone in its workspace can read it; those in it may be told",
  ],
  [
    "no-access",
    "unknown",
    "Whoever sees it can read it; those in it may be told",
  ],
] as const)(
  "a comment goes out only when those see the project whom the person read: %s",
  async (project, seen, readers) => {
    const about = {
      content: "Done",
      project_id: project,
      project_name: `Project ${project}`,
    };
    gate.clear();
    const asked = await Promise.all(
      (["public", "restricted", "team", "unknown"] as const).map(
        async (visibility_now) => {
          const { run, sent } = worker("harness");
          const note = { ...about, visibility_now };
          gate.allow(createSharedComment, note, "s_1");
          const result = await run(
            call(createSharedComment, note, fromSession)
          );
          return { result, sent, visibility_now };
        }
      )
    );
    for (const { result, sent, visibility_now } of asked) {
      if (visibility_now === seen) {
        assert.equal(result._tag, "Success");
        assert.deepEqual(
          writes(sent).map(({ body }) => body),
          [{ content: "Done", project_id: project }]
        );
      } else {
        assert.ok(
          result._tag === "Failure" &&
            result.failure instanceof NotWhatWasApproved
        );
        assert.equal(result.failure.reason, "seen_by_others");
        assert.deepEqual(writes(sent), []);
      }
    }
    const line = await worker().run(
      call(describeCommentShared, {
        arguments: { ...about, visibility_now: seen },
      })
    );
    assert.ok(line._tag === "Success");
    assert.ok(
      line.success.summary.endsWith(
        `comment on the project: "Done". ${readers}`
      ),
      line.success.summary
    );
  }
);

test("the person approving a call reads the project, the account, the title and what is said", async () => {
  const { run } = worker();
  const lines = [
    await run(
      call(describeCloseShared, { arguments: { ...ONE, account: "work" } })
    ),
    await run(call(describeReopenShared, { arguments: ONE })),
    await run(call(describeCommentShared, { arguments: NOTE })),
    await run(call(describeCommentShared, { arguments: PROJECT_NOTE })),
  ];
  const place = 'In the shared Todoist project "Project shared"';
  assert.deepEqual(
    lines.map((line) => line._tag === "Success" && line.success.summary),
    [
      `${place}, account "work": complete the task "Water the plants" with all below it, or move it to its next date if it repeats. Whoever made, assigned or has them may be told`,
      `${place}, default account: reopen the task "Water the plants", with those above it and its section if archived. Whoever made, assigned or has them may be told`,
      `${place}, default account: comment on the task "Water the plants": "Done". Those in it can read it and may be told`,
      `${place}, default account: comment on the project: "Done". Those in it can read it and may be told`,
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
  ["characters nobody sees", "\u200B".repeat(300)],
])(
  "no text pushes the project, the account or the task out of the line: %s",
  async (_what, long) => {
    const { run } = worker();
    const line = await run(
      call(describeCommentShared, {
        arguments: {
          ...NOTE,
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
        `^In the shared Todoist project ${quotes}, account "work": comment on the task ${quotes}: "Done"\\. Those in it can read it and may be told$`,
        "u"
      )
    );
    assert.doesNotMatch(summary, /[\p{Cc}\u200B\u202E]/u);
  }
);

test("the fullest lines keep whom they reach, beside the longest account name", async () => {
  const { run } = worker();
  const long = "Road trip ".repeat(30);
  const full = { account: "a".repeat(32), project_name: long, title: long };
  const input = { ...full, id: "6XGgmFVcrG5RRjVr" };
  const lines = [
    await run(call(describeCloseShared, { arguments: input })),
    await run(call(describeReopenShared, { arguments: input })),
    ...(await Promise.all(
      (["public", "restricted", "team", "unknown"] as const).map(
        async (visibility_now) =>
          await run(
            call(describeCommentShared, {
              arguments: {
                ...full,
                content: long,
                task_id: input.id,
                visibility_now,
              },
            })
          )
      )
    )),
  ];
  for (const line of lines) {
    assert.ok(line._tag === "Success", JSON.stringify(line));
    const { summary } = line.success;
    assert.ok(summary.length <= SHOWN, `${summary.length}: ${summary}`);
    assert.match(summary, / may be told$/u);
  }
});
