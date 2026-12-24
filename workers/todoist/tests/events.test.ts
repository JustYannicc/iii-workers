// The task event's poll against a stand-in for connect: what it asks Todoist's sync endpoint, and
// which changes it reports. No engine and no Todoist.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Layer, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { PollFailed } from "iii-effect-adapters/changes";
import { Owner } from "iii-effect-adapters/owner";
import { test } from "vitest";

import { TaskChange } from "../src/contracts.ts";
import { pollTasks } from "../src/events.ts";
import { settings } from "../src/settings.ts";

// The poll as one invocation, the way the event's poll function runs it.
const pollOnce = defineFunction({
  description: "Test: one poll of the task event.",
  error: PollFailed,
  id: "todoist::test-poll",
  input: Schema.Struct({ stored: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({
    changes: Schema.Array(TaskChange),
    cursor: Schema.String,
    owner: Schema.optional(Owner),
    restarted: Schema.optional(Schema.String),
    unreadable: Schema.Array(Schema.String),
  }),
});

const SINCE = "2026-12-10T10:00:00.000Z";
const DEFAULTS = {
  due_limit: 1000,
  event_attempts: 5,
  events_account: "",
  poll_seconds: 60,
};
const tokenOf = (stored: string) =>
  Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ token: Schema.String }))
  )(stored).token;
const cursor = (token: string, account = "work") =>
  JSON.stringify({ account, since: SINCE, token });

const poll = (
  answer: (sent: Sent) => { status: number; body: unknown },
  stored: string | undefined,
  value: typeof DEFAULTS
) => {
  const standIn = withConnect(
    serve(implement(pollOnce, (input) => pollTasks(input.stored))).pipe(
      Layer.provide(settings.of(value))
    ),
    answer
  );
  return {
    result: standIn.run(call(pollOnce, stored === undefined ? {} : { stored })),
    sent: standIn.sent,
  };
};

test("the first poll asks for every task once and reports nothing: it starts from now", async () => {
  const { result, sent } = poll(
    () => ({
      body: {
        items: [{ added_at: "2026-01-01T00:00:00Z", checked: false, id: "t1" }],
        sync_token: "tok-1",
      },
      status: 200,
    }),
    undefined,
    DEFAULTS
  );
  const done = await result;
  assert.ok(done._tag === "Success");
  assert.deepEqual(done.success.changes, []);
  assert.equal(tokenOf(done.success.cursor), "tok-1");
  // Whose the cursor is, so it goes when the person removes that account.
  assert.equal(done.success.owner?.account, "work");
  assert.deepEqual(
    sent.map(({ body, method, path }) => ({ body, method, path })),
    [
      {
        body: { resource_types: ["items"], sync_token: "*" },
        method: "POST",
        path: "/api/v1/sync",
      },
    ]
  );
});

test("a later poll sends the stored token and reports each task's change by id, without its content", async () => {
  const { result, sent } = poll(
    () => ({
      body: {
        items: [
          {
            added_at: "2026-12-10T10:05:00Z",
            checked: false,
            content: "Private words",
            id: "new",
            project_id: "p1",
            updated_at: "2026-12-10T10:05:00Z",
          },
          {
            added_at: "2026-11-01T00:00:00Z",
            checked: true,
            completed_at: "2026-12-10T10:06:00Z",
            id: "done",
            project_id: "p1",
          },
          {
            added_at: "2026-11-01T00:00:00Z",
            checked: false,
            completed_at: null,
            id: "edited",
            project_id: "p2",
            updated_at: "2026-12-10T10:07:00Z",
          },
          { id: "gone", is_deleted: true, updated_at: "2026-12-10T10:08:00Z" },
        ],
        sync_token: "tok-2",
      },
      status: 200,
    }),
    cursor("tok-1"),
    { ...DEFAULTS, events_account: "work" }
  );
  const done = await result;
  assert.ok(done._tag === "Success");
  assert.equal(sent[0]?.account, "work");
  assert.deepEqual(sent[0]?.body, {
    resource_types: ["items"],
    sync_token: "tok-1",
  });
  assert.deepEqual(
    done.success.changes.map(({ kind, task_id }) => [task_id, kind]),
    [
      ["new", "created"],
      ["done", "completed"],
      ["edited", "changed"],
      ["gone", "deleted"],
    ]
  );
  assert.deepEqual(done.success.changes[0], {
    account: "work",
    at: "2026-12-10T10:05:00Z",
    event_id: "work/new/2026-12-10T10:05:00Z",
    kind: "created",
    project_id: "p1",
    task_id: "new",
  });
  // The record and Todoist's own change time; a deletion a fixed marker. Never the token.
  assert.deepEqual(
    done.success.changes.map(({ event_id }) => event_id),
    [
      "work/new/2026-12-10T10:05:00Z",
      "work/done/2026-12-10T10:06:00Z",
      "work/edited/2026-12-10T10:07:00Z",
      "work/gone/deleted/2026-12-10T10:08:00Z",
    ]
  );
  assert.ok(!JSON.stringify(done.success.changes).includes("Private words"));
  assert.equal(tokenOf(done.success.cursor), "tok-2");
});

test("Todoist refusing the sync fails the poll, so the loop backs off and the token stays", async () => {
  const { result } = poll(
    () => ({ body: { error: "Too many requests" }, status: 429 }),
    cursor("tok-1"),
    DEFAULTS
  );
  const done = await result;
  assert.ok(done._tag === "Failure");
  assert.equal(done.failure._tag, "PollFailed");
  assert.match(done.failure.reason, /429/u);
});

// Todoist answering a token with everything, as when it dropped the token.
const fullAnswer = () => ({
  body: {
    full_sync: true,
    items: [{ added_at: "2026-12-10T10:05:00Z", checked: false, id: "t1" }],
    sync_token: "tok-9",
  },
  status: 200,
});

test("a cursor of another account, or a full answer to a token, starts again from now", async () => {
  const other = poll(fullAnswer, cursor("tok-1", "personal"), DEFAULTS);
  const switched = await other.result;
  assert.ok(switched._tag === "Success");
  assert.deepEqual(switched.success.changes, []);
  assert.equal(switched.success.restarted, "account_changed");
  assert.deepEqual(other.sent[0]?.body, {
    resource_types: ["items"],
    sync_token: "*",
  });
  const full = await poll(fullAnswer, cursor("tok-1"), DEFAULTS).result;
  assert.ok(full._tag === "Success");
  assert.deepEqual(full.success.changes, []);
  assert.equal(full.success.restarted, "token_dropped");
  assert.equal(tokenOf(full.success.cursor), "tok-9");
});

test("a task added and completed between two polls arrives once, as completed", async () => {
  const { result } = poll(
    () => ({
      body: {
        items: [
          {
            added_at: "2026-12-10T10:05:00Z",
            checked: true,
            completed_at: "2026-12-10T10:06:00Z",
            id: "quick",
            updated_at: "2026-12-10T10:06:00Z",
          },
        ],
        sync_token: "tok-2",
      },
      status: 200,
    }),
    cursor("tok-1"),
    DEFAULTS
  );
  const done = await result;
  assert.ok(done._tag === "Success");
  assert.deepEqual(
    done.success.changes.map(({ kind }) => kind),
    ["completed"]
  );
});

// One task changed, whichever token the poll came after.
const oneChange = () => ({
  body: {
    items: [
      {
        added_at: "2026-12-10T10:05:00Z",
        checked: false,
        id: "t1",
        updated_at: "2026-12-10T10:05:00Z",
      },
    ],
    sync_token: "tok-3",
  },
  status: 200,
});

test("one change has one id whichever token it came after, so two copies raise it once", async () => {
  const [one, two] = await Promise.all([
    poll(oneChange, cursor("tok-1"), DEFAULTS).result,
    poll(oneChange, cursor("tok-2"), DEFAULTS).result,
  ]);
  assert.ok(one._tag === "Success" && two._tag === "Success");
  assert.deepEqual(
    one.success.changes.map(({ event_id }) => event_id),
    two.success.changes.map(({ event_id }) => event_id)
  );
});

test("a task Todoist gives no time for is said as unreadable, not raised", async () => {
  const done = await poll(
    () => ({
      body: {
        items: [{ checked: false, id: "timeless" }],
        sync_token: "tok-2",
      },
      status: 200,
    }),
    cursor("tok-1"),
    DEFAULTS
  ).result;
  assert.ok(done._tag === "Success");
  assert.deepEqual(done.success.changes, []);
  assert.deepEqual(done.success.unreadable, ["timeless"]);
});
