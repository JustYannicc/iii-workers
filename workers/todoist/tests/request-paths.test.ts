// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. The paths are those of
// https://developer.todoist.com/openapi.json.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Effect } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  closeTask,
  deleteFilter,
  deleteReminder,
  getComment,
  getLabel,
  getProject,
  getReminder,
  getSection,
  getTask,
  listCollaborators,
  reopenTask,
  updateReminder,
  updateTask,
} from "../src/contracts.ts";
import { getProjectLive } from "../src/projects.ts";
import {
  closeTaskLive,
  getTaskLive,
  reopenTaskLive,
  updateTaskLive,
} from "../src/tasks.ts";
import { changes } from "./changes.ts";
import { NOTHING, ok, PROJECT, REMINDER, standIn } from "./fixtures.ts";

type Case = readonly [
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

/** Whose project the task is in is looked at first. */
const LOOKED = ["GET /api/v1/tasks/t1", "GET /api/v1/projects/p1"];

const MINE = {
  added_at: null,
  checked: false,
  completed_at: null,
  content: "Water the plants",
  description: "",
  due: null,
  id: "t1",
  labels: [],
  parent_id: null,
  priority: 1,
  project_id: "p1",
  section_id: null,
  updated_at: null,
};
/** A project only the person sees. */
const OWN_PROJECT = {
  ...PROJECT,
  access: { visibility: "restricted" },
  id: "p1",
  is_shared: false,
};

const tasks: readonly Case[] = [
  [call(getTask, { id: "t1" }), ["GET /api/v1/tasks/t1"]],
  [call(updateTask, { content: "a b/c", id: "t1" }), ["POST /api/v1/tasks/t1"]],
  [call(closeTask, { id: "t1" }), [...LOOKED, "POST /api/v1/tasks/t1/close"]],
  [call(reopenTask, { id: "t1" }), [...LOOKED, "POST /api/v1/tasks/t1/reopen"]],
  [call(getProject, { id: "p1" }), ["GET /api/v1/projects/p1"]],
];

for (const [effect, expected] of tasks) {
  test(`a task or project read sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(
      serve(
        getTaskLive,
        updateTaskLive,
        closeTaskLive,
        reopenTaskLive,
        getProjectLive
      ),
      ({ method, path }) => {
        if (method !== "GET") {
          return NOTHING;
        }
        return ok(path.startsWith("/api/v1/tasks/") ? MINE : OWN_PROJECT);
      }
    );
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}

const TASK = { content: "Water the plants" };
const FILTER = {
  color: "lime_green",
  id: "4638878",
  is_favorite: false,
  name: "Important",
  query: "priority 1",
};

const own: readonly Case[] = [
  [
    call(listCollaborators, { limit: 5, project_id: "p1" }),
    ["GET /api/v1/projects/p1/collaborators?limit=5"],
  ],
  [call(getSection, { id: "s1" }), ["GET /api/v1/sections/s1"]],
  [call(getLabel, { id: "2147509004" }), ["GET /api/v1/labels/2147509004"]],
  [call(getComment, { id: "c1" }), ["GET /api/v1/comments/c1"]],
  [call(getReminder, { id: "r1" }), ["GET /api/v1/reminders/r1"]],
  [
    call(updateReminder, { id: "r1", is_urgent: true }),
    ["GET /api/v1/reminders/r1", "POST /api/v1/reminders/r1"],
  ],
  [
    call(deleteReminder, {
      id: "r1",
      task_now: "Water the plants",
      when_now: "30 minutes before the task is due",
    }),
    [
      "GET /api/v1/reminders/r1",
      "GET /api/v1/tasks/6XGgmFVcrG5RRjVr",
      "DELETE /api/v1/reminders/r1",
    ],
  ],
  [
    call(deleteFilter, { id: "4638878", name_now: "Important" }),
    ["POST /api/v1/sync", "DELETE /api/v1/filters/4638878"],
  ],
];

for (const [effect, expected] of own) {
  test(`one of the person's own sends ${expected.join(", ")}`, async () => {
    const { run, sent } = standIn(({ path }) => {
      if (path === "/api/v1/sync") {
        return ok({ filters: [FILTER] });
      }
      return ok(path.startsWith("/api/v1/tasks/") ? TASK : REMINDER);
    });
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}

for (const one of changes) {
  test(`${one.id} sends ${one.expected.paths.join(", ")}`, async () => {
    const { sent } = await one.approved();
    assert.deepEqual(sent.map(wentTo), one.expected.paths);
  });
}
