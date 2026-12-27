/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// One chat follows one task until it is completed or deleted: `todoist::task::watch` and its
// siblings. The answers and events carry the task's state, never its words.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineWatch } from "iii-effect-adapters/watch-contract";
import { takesOnly } from "person-approval/line";

import { account } from "./fields.ts";

/** What a watch says of the task. */
export const TaskState = Schema.Struct({
  account: Schema.String,
  completed_count: Schema.Int.annotate({
    description:
      "How often it was completed. A repeating task is not done then: Todoist moves it to its next day.",
  }),
  due: Schema.NullOr(Schema.String).annotate({
    description:
      "The day it is due, or the day and time; null when it has none.",
  }),
  parent_id: Schema.NullOr(Schema.String),
  priority: Schema.Int.annotate({ description: "1 (normal) to 4 (urgent)." }),
  project_id: Schema.String,
  section_id: Schema.NullOr(Schema.String),
  state: Schema.Literals(["open", "completed", "gone"]).annotate({
    description:
      "gone when Todoist no longer shows it to the account and does not list it as completed: deleted, or moved out of reach.",
  }),
  task_id: Id,
});
export type TaskState = typeof TaskState.Type;

export const WatchedTask = Schema.Struct({
  account,
  task_id: Id.annotate({
    description: "The task's id, from a list or its link.",
  }),
});
export type WatchedTask = typeof WatchedTask.Type;

export const taskWatch = defineWatch({
  called: "a Todoist task",
  doneWhen: "completed or gone",
  kinds:
    "completed_once (a repeating task, which goes on), rescheduled, moved (to another project or section) or priority_changed, and at the end completed or gone",
  prefix: "todoist::tasks",
  readWith: "todoist::tasks::get",
  snapshot: TaskState,
  takesOnly,
  thing: WatchedTask,
});

export const {
  onEvent: taskEvent,
  unwatch: unwatchTask,
  watch: watchTask,
  watchLook: lookAtTasks,
  watchStatus: taskWatchStatus,
} = taskWatch;
