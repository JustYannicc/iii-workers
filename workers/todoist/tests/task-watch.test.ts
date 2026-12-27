// The watch of one task on a test worker, with a stand-in for connect::request. The rules every
// watch keeps are tested in iii-effect-adapters; here: what is asked, and what counts as news.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Result, Schema } from "effect";
import { call } from "iii-effect";
import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import { settings } from "../src/settings.ts";
import { taskWatch } from "../src/task-watch-contracts.ts";
import { taskNews, taskWatching } from "../src/task-watch.ts";

const TASK = {
  added_at: "2026-12-01T10:00:00Z",
  checked: false,
  completed_at: null,
  content: "Private title",
  description: "Private words",
  due: { date: "2026-12-30" },
  id: "t1",
  labels: ["private"],
  parent_id: null,
  priority: 1,
  project_id: "p1",
  section_id: null,
  updated_at: "2026-12-02T10:00:00Z",
};

/** The same as a watch says it. */
const STATE = {
  account: "work",
  completed_count: 0,
  due: "2026-12-30",
  parent_id: null,
  priority: 1,
  project_id: "p1",
  section_id: null,
  state: "open",
  task_id: "t1",
} as const;

const begin = call(taskWatch.watch, {
  expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  thing: { task_id: "t1" },
  watch_id: "w1",
});

const standIn = (answer: Answer | ((sent: Sent) => Answer)) =>
  withConnect(
    taskWatching.layer.pipe(
      Layer.provide(
        settings.of({
          due_limit: 1000,
          event_attempts: 5,
          events_account: "",
          poll_seconds: 60,
        })
      )
    ),
    answer
  );

const watchTask = (answer: Answer) => {
  const todoist = standIn(answer);
  return { result: todoist.run(begin), sent: todoist.sent };
};

/** What an answer names as untold, by kind. */
const kindsOf = ({
  untold,
}: {
  readonly untold: readonly { readonly kind: string }[];
}) => untold.map(({ kind }) => kind);

test("watch reads the task once, names its account and carries none of its words", async () => {
  const { result, sent } = watchTask({ body: TASK, status: 200 });
  const answer = Result.getOrThrow(await result);
  assert.equal(answer.status, "active");
  assert.equal(answer.thing.account, "work");
  assert.deepEqual(answer.snapshot, STATE);
  assert.equal(JSON.stringify(answer).toLowerCase().includes("private"), false);
  assert.equal(sent.length, 1);
});

test("a task Todoist does not know, or Todoist not answering, starts no watch", async () => {
  const answers = await Promise.all(
    [404, 503].map(
      async (status) => await watchTask({ body: {}, status }).result
    )
  );
  for (const answer of answers) {
    assert.equal(
      Result.getOrThrow(Result.flip(answer))._tag,
      "WatchUnreadable"
    );
  }
});

/** The task is watched, then Todoist answers 404 for it and `completed` to what was completed. */
const watchedThenNotShown = async (completed: Answer) => {
  let shown = true;
  const todoist = standIn((sent) => {
    if (sent.path.includes("/completed/")) {
      return completed;
    }
    return shown ? { body: TASK, status: 200 } : { body: {}, status: 404 };
  });
  const again = await todoist.run(
    Effect.gen(function* watchTwice() {
      yield* begin;
      shown = false;
      return yield* begin;
    })
  );
  return { answer: Result.getOrThrow(again), sent: todoist.sent };
};

test("a task Todoist no longer shows was completed when it lists it so", async () => {
  const { answer, sent } = await watchedThenNotShown({
    body: { items: [{ id: "t0" }, { id: "t1" }], next_cursor: null },
    status: 200,
  });
  assert.deepEqual(
    [answer.status, answer.snapshot.state, kindsOf(answer)],
    ["completed", "completed", ["completed"]]
  );
  assert.equal(sent.at(-1)?.query?.project_id, "p1");
});

test("a completed task starts nothing, although Todoist no longer shows it", async () => {
  let shown = true;
  const todoist = standIn((sent) => {
    if (sent.path.includes("/completed/")) {
      return { body: { items: [{ id: "t1" }] }, status: 200 };
    }
    return shown ? { body: TASK, status: 200 } : { body: {}, status: 404 };
  });
  const result = await todoist.run(
    Effect.gen(function* watchDone() {
      yield* begin;
      shown = false;
      yield* begin;
      return yield* begin;
    })
  );
  const again = Result.getOrThrow(result);
  assert.deepEqual(
    [again.status, again.stopped_because, again.untold],
    ["completed", "done", []]
  );
});

test("one it does not list as completed is gone", async () => {
  const { answer } = await watchedThenNotShown({
    body: { items: [], next_cursor: null },
    status: 200,
  });
  assert.deepEqual(
    [answer.status, answer.snapshot.state, kindsOf(answer)],
    ["completed", "gone", ["gone"]]
  );
});

test("a new day, place or priority is news, anything else is not", () => {
  assert.deepEqual(taskNews(STATE, { ...STATE, parent_id: "t0" }), []);
  assert.deepEqual(taskNews(STATE, { ...STATE, due: null }), ["rescheduled"]);
  assert.deepEqual(
    taskNews(STATE, { ...STATE, priority: 4, section_id: "s1" }),
    ["moved", "priority_changed"]
  );
});

test("a repeating task somebody completed is told as that, not as rescheduled", () => {
  assert.deepEqual(
    taskNews(STATE, { ...STATE, completed_count: 1, due: "2027-01-06" }),
    ["completed_once"]
  );
});

test("a task moved and completed between two looks is completed, not gone", async () => {
  let shown = true;
  const todoist = standIn((sent) => {
    if (sent.path.includes("/completed/")) {
      const project = sent.query?.project_id;
      const items = project === undefined ? [{ id: "t1" }] : [];
      return { body: { items }, status: 200 };
    }
    return shown ? { body: TASK, status: 200 } : { body: {}, status: 404 };
  });
  const result = await todoist.run(
    Effect.gen(function* body() {
      yield* begin;
      shown = false;
      return yield* begin;
    })
  );
  const answer = Result.getOrThrow(result);
  assert.equal(answer.snapshot.state, "completed");
  assert.deepEqual(kindsOf(answer), ["completed"]);
});

test("a field the watch does not take is refused by its name", () => {
  const sent = {
    expires_at: "2026-12-30T12:00:00Z",
    thing: { task_id: "t1" },
    watch_id: "w1",
  };
  const calls = {
    "todoist::tasks::unwatch": { watch_id: "w1" },
    "todoist::tasks::watch": sent,
    "todoist::tasks::watch-look": {},
  };
  const exported = Object.values(taskWatch);
  assert.deepEqual(droppedByWrites({ calls, exported }), []);
  const inside = { ...sent, thing: { ...sent.thing, project: "x" } };
  assert.throws(
    () => Schema.decodeUnknownSync(taskWatch.watch.input)(inside),
    /it takes no field thing\.project/u
  );
});
