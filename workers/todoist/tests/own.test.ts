// The person's own things: a project, a label, reminders and saved filters, and the reads beside
// them. What goes to Todoist, what comes back, and what is refused. Reminders and projects answer
// as Todoist's OpenAPI document gives them, filters as https://developer.todoist.com/api/v1/sync/filters.md
// and https://developer.todoist.com/api/v1/sync/overview.md do. No engine and no Todoist.
import assert from "node:assert/strict";

import { refusedWith, wentTo } from "connect/testing";
import type { Sent } from "connect/testing";
import { Schema } from "effect";
import type { Result } from "effect";
import { call } from "iii-effect";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  createFilter,
  createLabel,
  createProject,
  createReminder,
  deleteFilter,
  deleteReminder,
  describeDeleteFilter,
  describeDeleteReminder,
  getReminder,
  listArchivedProjects,
  listArchivedSections,
  listCollaborators,
  listFilters,
  listReminders,
  NotWhatWasApproved,
  updateFilter,
  updateReminder,
} from "../src/contracts.ts";
import {
  approvedCall,
  fromSession,
  gate,
  LABEL,
  LABEL_KEPT,
  NOTHING,
  ok,
  PROJECT,
  PROJECT_KEPT,
  REMINDER,
  REMINDER_KEPT,
  SECTION,
  SECTION_KEPT,
  standIn,
} from "./fixtures.ts";

const FILTER = {
  color: "lime_green",
  description: "Everything I owe the launch this week.",
  id: "4638878",
  is_deleted: false,
  is_favorite: false,
  is_frozen: false,
  item_order: 3,
  name: "Important",
  order_key: "a3",
  query: "priority 1",
};
const SYNC_TOKEN =
  "cdTUEvJoChiaMysD7vJ14UnhN-FRdP-IS3aisOUpl3aGlIQA9qosBgvMmhbn";

const Commands = Schema.Struct({
  commands: Schema.Tuple([
    Schema.Struct({
      args: Schema.Json,
      temp_id: Schema.optionalKey(Schema.String),
      type: Schema.String,
      uuid: Schema.String,
    }),
  ]),
});
/** Whether a sync request only reads. */
const isRead = (sent: Sent) => !Schema.is(Commands)(sent.body);
const commandIn = (sent: Sent | undefined) =>
  Schema.decodeUnknownSync(Commands)(sent?.body).commands[0];

test("making a project sends what was given and keeps the contract's fields", async () => {
  const { run, sent } = standIn(ok(PROJECT));
  const result = await run(
    call(createProject, { account: "work", color: "charcoal", name: "Launch" })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      body: { color: "charcoal", name: "Launch" },
      method: "POST",
      path: "/api/v1/projects",
      service: "todoist",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, PROJECT_KEPT);
});

test("making a label sends what was given and keeps the contract's fields", async () => {
  const { run, sent } = standIn(ok(LABEL));
  const result = await run(call(createLabel, { name: "Priority" }));
  assert.deepEqual(sent, [
    {
      body: { name: "Priority" },
      method: "POST",
      path: "/api/v1/labels",
      service: "todoist",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, LABEL_KEPT);
});

test("a label past the plan's limit is refused with Todoist's status", async () => {
  const { run } = standIn({
    body: { error: "Premium only", error_tag: "PREMIUM_ONLY" },
    status: 403,
  });
  const result = await run(call(createLabel, { name: "Priority" }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(refusedWith(result.failure), { code: "other", status: 403 });
});

for (const [name, given, body] of [
  [
    "before the task is due",
    { minute_offset: 30 },
    { minute_offset: 30, reminder_type: "relative" },
  ],
  [
    "in a person's words, as an alarm",
    { due_string: "tomorrow at 9am", is_urgent: true },
    {
      due: { string: "tomorrow at 9am" },
      is_urgent: true,
      reminder_type: "absolute",
    },
  ],
  [
    "at a date and time",
    { due_date: "2025-02-12T09:00:00" },
    { due: { date: "2025-02-12T09:00:00" }, reminder_type: "absolute" },
  ],
] as const) {
  test(`a reminder ${name} reminds the person alone`, async () => {
    const { run, sent } = standIn(ok(REMINDER));
    const result = await run(
      call(createReminder, { ...given, task_id: REMINDER.item_id })
    );
    assert.deepEqual(sent, [
      {
        body: { ...body, task_id: REMINDER.item_id },
        method: "POST",
        path: "/api/v1/reminders",
        service: "todoist",
      },
    ]);
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, REMINDER_KEPT);
  });
}

test("a reminder without a time, or with two, is refused before anything is sent", async () => {
  const { run, sent } = standIn(ok(REMINDER));
  const never = await run(call(createReminder, { task_id: "t1" }));
  assert.ok(never._tag === "Failure");
  const twice = await run(
    call(createReminder, {
      due_string: "tomorrow at 9am",
      minute_offset: 30,
      task_id: "t1",
    })
  );
  assert.ok(twice._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("changing the person's reminder first reads whom it reminds", async () => {
  const { run, sent } = standIn(ok(REMINDER));
  const result = await run(
    call(updateReminder, {
      account: "work",
      id: REMINDER.id,
      minute_offset: 10,
    })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/api/v1/reminders/6XGgmFQrx44wfGHr",
      service: "todoist",
    },
    {
      account: "work",
      body: { minute_offset: 10 },
      method: "POST",
      path: "/api/v1/reminders/6XGgmFQrx44wfGHr",
      service: "todoist",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    ...REMINDER_KEPT,
    before: { minute_offset: 30 },
  });
});

const TASK = { content: "Water the plants", id: REMINDER.item_id };
const reminder = {
  id: REMINDER.id,
  task_now: "Water the plants",
  when_now: "30 minutes before the task is due",
};
const withTask =
  (found: typeof REMINDER) =>
  ({ method, path }: Sent) => {
    if (method === "DELETE") {
      return NOTHING;
    }
    return ok(path.startsWith("/api/v1/tasks/") ? TASK : found);
  };

test("deleting a reminder checks its task and its time, then hands its id back", async () => {
  const { run, sent } = standIn(withTask(REMINDER));
  const result = await run(approvedCall(deleteReminder, reminder));
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v1/reminders/6XGgmFQrx44wfGHr",
    "GET /api/v1/tasks/6XGgmFVcrG5RRjVr",
    "DELETE /api/v1/reminders/6XGgmFQrx44wfGHr",
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { id: REMINDER.id });
});

test("a reminder or a filter is not deleted without the person's approval, and nothing is read", async () => {
  gate.clear();
  const { run, sent } = standIn(withTask(REMINDER));
  const results = [
    await run(call(deleteReminder, reminder, fromSession)),
    await run(
      call(deleteFilter, { id: "4638878", name_now: "Important" }, fromSession)
    ),
  ];
  for (const result of results) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NeedsPersonApproval");
  }
  assert.deepEqual(sent, []);
});

test("a reminder of another task, or at another time, than the call says is kept", async () => {
  const { run, sent } = standIn(withTask(REMINDER));
  const task = await run(
    approvedCall(deleteReminder, { ...reminder, task_now: "Call Ada" })
  );
  const time = await run(
    approvedCall(deleteReminder, {
      ...reminder,
      when_now: "when the task is due",
    })
  );
  assert.ok(task._tag === "Failure" && time._tag === "Failure");
  assert.equal(task.failure._tag, "NotWhatWasApproved");
  assert.equal(time.failure._tag, "NotWhatWasApproved");
  assert.ok(!JSON.stringify(task.failure).includes("Call Ada"));
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("a deletion of the person's own carries a line to ask them with", async () => {
  const { run } = standIn(NOTHING);
  const ofReminder = await run(
    call(describeDeleteReminder, { arguments: reminder })
  );
  const ofFilter = await run(
    call(describeDeleteFilter, {
      arguments: { account: "work", id: "4638878", name_now: "Important" },
    })
  );
  assert.ok(ofReminder._tag === "Success" && ofFilter._tag === "Success");
  assert.equal(
    ofReminder.success.summary,
    'Delete your Todoist reminder of "Water the plants" for good; the task stays. It goes off "30 minutes before the task is due". As default account (6XGgmFQrx44wfGHr)'
  );
  assert.equal(
    ofFilter.success.summary,
    'Delete your saved Todoist filter "Important" for good; the tasks it showed stay. As account "work" (4638878)'
  );
  assert.equal(
    deleteReminder.approvalDescribe,
    "todoist::reminders::delete::describe"
  );
  assert.equal(
    deleteFilter.approvalDescribe,
    "todoist::filters::delete::describe"
  );
});

test("a reminder that goes to someone else is neither changed nor deleted", async () => {
  const { run, sent } = standIn(
    withTask({ ...REMINDER, notify_uid: "7654321" })
  );
  const changed = await run(
    call(updateReminder, { id: REMINDER.id, minute_offset: 10 })
  );
  assert.ok(changed._tag === "Failure");
  assert.equal(changed.failure._tag, "NotTheirReminder");
  const deleted = await run(approvedCall(deleteReminder, reminder));
  assert.ok(deleted._tag === "Failure");
  assert.equal(deleted.failure._tag, "NotTheirReminder");
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET", "GET"]
  );
});

/** A reminder at a set time, as https://developer.todoist.com/api/v1/sync/reminders.md shows one. */
const ABSOLUTE = {
  ...REMINDER,
  due: {
    date: "2016-08-05T07:00:00.000000Z",
    is_recurring: false,
    lang: "en",
    string: "tomorrow at 10:00",
    timezone: null,
  },
  minute_offset: null,
  type: "absolute",
};

test("a reminder keeps its kind: minutes only before a task, a time only at a set one", async () => {
  const fixed = standIn(ok(ABSOLUTE));
  const minutes = await fixed.run(
    call(updateReminder, { id: REMINDER.id, minute_offset: 10 })
  );
  const relative = standIn(ok(REMINDER));
  const time = await relative.run(
    call(updateReminder, { due_string: "tomorrow", id: REMINDER.id })
  );
  assert.ok(minutes._tag === "Failure" && time._tag === "Failure");
  assert.equal(minutes.failure._tag, "OtherKindOfReminder");
  assert.equal(time.failure._tag, "OtherKindOfReminder");
  assert.deepEqual(
    [...fixed.sent, ...relative.sent].map(({ method }) => method),
    ["GET", "GET"]
  );
  const moved = await fixed.run(
    call(updateReminder, {
      due_date: "2026-12-24T09:00:00Z",
      id: REMINDER.id,
    })
  );
  assert.ok(moved._tag === "Success");
  assert.equal(
    moved.success.when,
    '5 August 2016, 07:00 UTC, written as "tomorrow at 10:00"'
  );
  const { lang: _lang, ...due } = ABSOLUTE.due;
  assert.deepEqual(moved.success.before, { due });
  const alarm = await fixed.run(
    call(updateReminder, { id: REMINDER.id, is_urgent: true })
  );
  assert.ok(alarm._tag === "Success");
  assert.deepEqual(alarm.success.before, { is_urgent: false });
});

for (const [name, due, when] of [
  [
    "a time in the person's own zone",
    { date: "2026-12-24T09:00:00.000000", string: "tomorrow at 9am" },
    '24 December 2026, 09:00, written as "tomorrow at 9am"',
  ],
  [
    "a fixed time in its own zone, a day later there",
    { date: "2018-11-15T17:30:00.000000Z", timezone: "Asia/Jakarta" },
    "16 November 2018, 00:30 Asia/Jakarta",
  ],
  [
    "a fixed time in a zone nobody knows",
    { date: "2018-11-15T17:30:00Z", timezone: "Mars/Olympus" },
    "15 November 2018, 17:30 UTC",
  ],
  ["a day alone", { date: "2026-12-24", string: "" }, "24 December 2026"],
  ["something else, as it is", { date: "someday" }, "someday"],
] as const) {
  test(`a reminder says when in plain words: ${name}`, async () => {
    const { run } = standIn(
      ok({ ...REMINDER, due, minute_offset: null, type: "absolute" })
    );
    const read = await run(call(getReminder, { id: REMINDER.id }));
    assert.ok(read._tag === "Success", JSON.stringify(read));
    assert.equal(read.success.when, when);
  });
}

test("only the times Todoist documents are taken: local, or in UTC with a Z", async () => {
  const { run, sent } = standIn(ok(REMINDER));
  const offset = await run(
    call(createReminder, {
      due_date: "2026-12-24T09:00:00+01:00",
      task_id: "t1",
    })
  );
  assert.ok(offset._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("listing reminders of a task keeps the contract's fields", async () => {
  const { run, sent } = standIn(
    ok({ next_cursor: "c.2", results: [REMINDER] })
  );
  const result = await run(call(listReminders, { task_id: REMINDER.item_id }));
  assert.deepEqual(sent[0]?.query, { task_id: REMINDER.item_id });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    next_cursor: "c.2",
    reminders: [REMINDER_KEPT],
  });
});

test("saved filters come from the sync endpoint, deleted ones left out", async () => {
  const { run, sent } = standIn(
    ok({
      filters: [FILTER, { ...FILTER, id: "4638879", is_deleted: true }],
      full_sync: true,
      sync_token: SYNC_TOKEN,
    })
  );
  const result = await run(call(listFilters, { account: "work" }));
  assert.deepEqual(sent, [
    {
      account: "work",
      body: { resource_types: ["filters"], sync_token: "*" },
      method: "POST",
      path: "/api/v1/sync",
      service: "todoist",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    filters: [
      {
        color: "lime_green",
        description: "Everything I owe the launch this week.",
        id: "4638878",
        is_favorite: false,
        name: "Important",
        query: "priority 1",
      },
    ],
  });
});

test("saving a filter sends one command and hands back the id Todoist gave it", async () => {
  const { run, sent } = standIn((asked) => {
    const { temp_id = "", uuid } = commandIn(asked);
    return ok({
      sync_status: { [uuid]: "ok" },
      sync_token: SYNC_TOKEN,
      temp_id_mapping: { [temp_id]: "4638878" },
    });
  });
  const result = await run(
    call(createFilter, { name: "Important", query: "priority 1" })
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.path, "/api/v1/sync");
  const { args, type } = commandIn(sent[0]);
  assert.equal(type, "filter_add");
  assert.deepEqual(args, { name: "Important", query: "priority 1" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { id: "4638878" });
});

test("changing a filter sends one command with the fields given", async () => {
  const { run, sent } = standIn((asked) =>
    ok(
      isRead(asked)
        ? { filters: [FILTER] }
        : { sync_status: { [commandIn(asked).uuid]: "ok" } }
    )
  );
  const result = await run(
    call(updateFilter, { id: "4638878", query: "priority 4" })
  );
  assert.equal(sent.length, 2);
  const { args, type } = commandIn(sent[1]);
  assert.equal(type, "filter_update");
  assert.deepEqual(args, { id: "4638878", query: "priority 4" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    before: { query: "priority 1" },
    id: "4638878",
  });
});

test("a filter's color and favorite come back too, and notes it never had as empty", async () => {
  const { description: _none, ...bare } = FILTER;
  const { run } = standIn((asked) =>
    ok(
      isRead(asked)
        ? { filters: [bare] }
        : { sync_status: { [commandIn(asked).uuid]: "ok" } }
    )
  );
  const result = await run(
    call(updateFilter, {
      color: "red",
      description: "New",
      id: "4638878",
      is_favorite: true,
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, {
    color: "lime_green",
    description: "",
    is_favorite: false,
  });
});

test("a filter the account does not have is not changed", async () => {
  const { run, sent } = standIn(ok({ filters: [FILTER] }));
  const result = await run(
    call(updateFilter, { id: "4638879", query: "priority 4" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.equal(result.failure.reason, "not_there");
  assert.ok(sent.every(isRead));
});

test("a command Todoist refuses inside a 200 is a refusal with its status, without its words", async () => {
  const { run } = standIn((asked) =>
    ok(
      isRead(asked)
        ? { filters: [FILTER] }
        : {
            sync_status: {
              [commandIn(asked).uuid]: {
                error: "Invalid argument value",
                error_code: 20,
                error_extra: { argument: "query", explanation: "priority 9" },
                error_tag: "INVALID_ARGUMENT_VALUE",
                http_code: 400,
              },
            },
          }
    )
  );
  const result = await run(
    call(updateFilter, { id: "4638878", query: "priority 9" })
  );
  assert.ok(result._tag === "Failure");
  assert.deepEqual(refusedWith(result.failure), { code: "other", status: 400 });
  assert.ok(!JSON.stringify(result.failure).includes("priority 9"));
});

test("a command Todoist had trouble with inside a 200 may have been carried out", async () => {
  const { run } = standIn((asked) =>
    ok({ sync_status: { [commandIn(asked).uuid]: { http_code: 500 } } })
  );
  const result = await run(
    call(createFilter, { name: "Important", query: "priority 1" })
  );
  assert.ok(result._tag === "Failure");
  assert.deepEqual(refusedWith(result.failure), { code: "other", status: 500 });
  assert.match(
    String(result.failure),
    /Nobody can tell whether the change was made/u
  );
});

test("a sync answer that does not name the command is not taken for a success", async () => {
  const { run } = standIn(ok({ sync_status: {} }));
  const result = await run(
    call(createFilter, { name: "Important", query: "priority 1" })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "UnexpectedAnswer");
});

test("deleting a filter checks its name first, then hands its id back", async () => {
  const { run, sent } = standIn(({ method }) =>
    method === "DELETE"
      ? NOTHING
      : ok({ filters: [FILTER], sync_token: SYNC_TOKEN })
  );
  const other = await run(
    approvedCall(deleteFilter, { id: "4638878", name_now: "Someday" })
  );
  assert.ok(other._tag === "Failure");
  assert.equal(other.failure._tag, "NotWhatWasApproved");
  const gone = await run(
    approvedCall(deleteFilter, { id: "1", name_now: "Important" })
  );
  assert.ok(gone._tag === "Failure");
  assert.ok(gone.failure._tag === "NotWhatWasApproved");
  assert.equal(gone.failure.reason, "not_there");
  const result = await run(
    approvedCall(deleteFilter, { id: "4638878", name_now: "Important" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { id: "4638878" });
  assert.deepEqual(sent.map(wentTo), [
    "POST /api/v1/sync",
    "POST /api/v1/sync",
    "POST /api/v1/sync",
    "DELETE /api/v1/filters/4638878",
  ]);
});

test("archived projects and sections come a page at a time", async () => {
  const projects = await standIn(
    ok({ next_cursor: "c.2", results: [{ ...PROJECT, is_archived: true }] })
  ).run(call(listArchivedProjects, { limit: 1 }));
  assert.ok(projects._tag === "Success");
  assert.deepEqual(projects.success, {
    next_cursor: "c.2",
    projects: [{ ...PROJECT_KEPT, is_archived: true }],
  });

  // Todoist leaves next_cursor out of the last page here.
  const { run, sent } = standIn(
    ok({
      completed_info: [{ completed_items: 7, section_id: SECTION.id }],
      has_more: false,
      sections: [SECTION],
      total: 1,
    })
  );
  const sections = await run(
    call(listArchivedSections, { project_id: PROJECT.id })
  );
  assert.deepEqual(sent[0]?.query, { project_id: PROJECT.id });
  assert.ok(sections._tag === "Success");
  assert.deepEqual(sections.success, {
    next_cursor: null,
    sections: [SECTION_KEPT],
  });
});

test("who shares a project comes back with names and emails", async () => {
  const someone = {
    email: "email@example.org",
    id: "0192837465",
    name: "John Smith",
  };
  const { run } = standIn(ok({ next_cursor: null, results: [someone] }));
  const result = await run(call(listCollaborators, { project_id: PROJECT.id }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    collaborators: [someone],
    next_cursor: null,
  });
});

const summary = <E>(result: Result.Result<{ summary: string }, E>) => {
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.summary;
};

test("every field deleting a reminder or a filter takes changes its line", async () => {
  const { run } = standIn(NOTHING);
  const LONG = "Road trip ".repeat(40);
  assert.deepEqual(
    [
      ...(await unshownFields({
        contract: deleteReminder,
        crowd: { task_now: LONG },
        held: {
          id: "task_now and when_now, which have to be that reminder's; the line has the id when there is room",
        },
        lineOf: async (input) =>
          summary(
            await run(call(describeDeleteReminder, { arguments: input }))
          ),
        plain: reminder,
        samples: [
          { account: "work" },
          { task_now: "Buy Milk" },
          { when_now: "when the task is due" },
        ],
      })),
      ...(await unshownFields({
        contract: deleteFilter,
        crowd: { name_now: LONG },
        held: {
          id: "name_now, which has to be that filter's; the line has the id when there is room",
        },
        lineOf: async (input) =>
          summary(await run(call(describeDeleteFilter, { arguments: input }))),
        plain: { id: "4638878", name_now: "Important" },
        samples: [{ account: "work" }, { name_now: "Urgent" }],
      })),
    ],
    []
  );
});
