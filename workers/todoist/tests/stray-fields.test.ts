// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no Todoist.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { AnySpec } from "iii-effect/contract";
import { test } from "vitest";

import { assignTask } from "../src/contracts.ts";

const exported: readonly unknown[] = Object.values(
  await import("../src/contracts.ts")
);
/** The three of a watch, whose input every worker with one has from iii-effect-adapters. */
const OF_THE_WATCH: ReadonlySet<unknown> = new Set([
  "todoist::tasks::unwatch",
  "todoist::tasks::watch",
  "todoist::tasks::watch-look",
]);
const writes = exported.filter(
  (value): value is AnySpec =>
    typeof value === "object" &&
    value !== null &&
    "onBehalf" in value &&
    "id" in value &&
    // The engine puts fields of its own into what it hands an observer.
    value.id !== "todoist::on-account-removed" &&
    !OF_THE_WATCH.has(value.id)
);

const byId = { id: "i1" };
const named = { id: "i1", name_now: "Launch" };
const shared = { id: "i1", project_name: "Launch", title: "Write" };
const task = { id: "i1", task_now: "Write" };
const seen = { visibility_now: "restricted" };
const comment = { id: "i1", starts_with: "Hello" };
const ada = { email: "ada@example.com", id: "12", name: "Ada" };

/** A call each write takes, by its id. */
const calls = new Map<string, object>([
  ["todoist::comments::create", { content: "Hello", project_id: "p1" }],
  [
    "todoist::comments::create-shared",
    { ...seen, content: "Hello", project_id: "p1", project_name: "Launch" },
  ],
  ["todoist::comments::delete", comment],
  ["todoist::comments::update", { ...comment, content: "Hello again" }],
  ["todoist::filters::create", { name: "Today", query: "today" }],
  ["todoist::filters::delete", named],
  ["todoist::filters::update", { ...byId, name: "Today" }],
  ["todoist::labels::create", { name: "home" }],
  ["todoist::labels::delete", named],
  ["todoist::labels::update", { ...byId, name: "home" }],
  ["todoist::projects::archive", byId],
  ["todoist::projects::archive-shared", { ...named, ...seen }],
  ["todoist::projects::archive-whole", { ...named, sub_projects: ["Press"] }],
  ["todoist::projects::create", { name: "Launch" }],
  ["todoist::projects::delete", { ...named, sub_projects: [] }],
  ["todoist::projects::unarchive", byId],
  ["todoist::projects::unarchive-shared", { ...named, ...seen }],
  ["todoist::projects::update", { ...byId, name: "Launch" }],
  [
    "todoist::reminders::create",
    { due_date: "2026-12-24T09:00:00Z", task_id: "t1" },
  ],
  ["todoist::reminders::delete", { ...task, when_now: "tomorrow at 9" }],
  ["todoist::reminders::update", { ...byId, due_date: "2026-12-24T09:00:00Z" }],
  ["todoist::sections::archive", byId],
  ["todoist::sections::archive-whole", { ...named, open_tasks: 2 }],
  ["todoist::sections::create", { name: "Food", project_id: "p1" }],
  ["todoist::sections::delete", named],
  ["todoist::sections::unarchive", byId],
  ["todoist::sections::update", { ...byId, name: "Food" }],
  ["todoist::tasks::assign", { ...task, assignee: ada }],
  ["todoist::tasks::close", byId],
  ["todoist::tasks::close-shared", shared],
  ["todoist::tasks::create", { content: "Write" }],
  ["todoist::tasks::delete", { ...task, sub_tasks: 0 }],
  ["todoist::tasks::move", { ...byId, project_id: "p1" }],
  [
    "todoist::tasks::move-shared",
    {
      ...shared,
      ...seen,
      project_id: "p2",
      to_project_name: "Next",
    },
  ],
  ["todoist::tasks::reopen", byId],
  ["todoist::tasks::reopen-shared", shared],
  ["todoist::tasks::update", { ...byId, content: "Write" }],
]);

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    writes.map(({ id }) => id).toSorted(),
    [...calls.keys()].toSorted()
  );
  for (const { id, input } of writes) {
    const take = Schema.decodeUnknownSync(input);
    take(calls.get(id));
    assert.throws(
      () => take({ ...calls.get(id), not_a_field: "Later" }),
      /it takes no field not_a_field/u,
      id
    );
  }
});

test("a field too many inside another is refused by its path", () => {
  assert.throws(
    () =>
      Schema.decodeUnknownSync(assignTask.input)({
        ...task,
        assignee: { ...ada, role: "admin" },
      }),
    /it takes no field assignee\.role/u
  );
});
