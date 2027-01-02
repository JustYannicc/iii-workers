// A move can change who sees a task and everything below it.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import {
  ById,
  Failure,
  nameNow,
  optional,
  SendFailure,
  visibilityNow,
} from "./fields.ts";
import { Task } from "./shapes.ts";

const Destination = Schema.Struct({
  ...ById.fields,
  parent_id: optional(Id, "Make it a sub-task of this task."),
  project_id: optional(Id, "Move it to this project outside any section."),
  section_id: optional(Id, "Move it to this section."),
});

const oneDestination = Schema.makeFilter(
  ({ parent_id, project_id, section_id }: typeof Destination.Type) =>
    [parent_id, project_id, section_id].filter((id) => id !== undefined)
      .length === 1 ||
    "give exactly one of project_id, section_id and parent_id"
);

export const moveTask = defineFunction({
  description:
    "Moves a task with its sub-tasks. Give exactly one of project_id, section_id and parent_id. Both projects must be personal and private. Otherwise use todoist::tasks::move-shared.",
  error: Failure,
  id: "todoist::tasks::move",
  input: takesOnly(Destination).check(oneDestination),
  onBehalf: "nobody_else",
  output: Task,
  title: "Move a private Todoist task",
});

const shared = { id: "todoist::tasks::move-shared" };
export const moveSharedTask = defineFunction({
  ...shared,
  approvalDescribe: describeId(shared),
  description:
    "Moves a task and its sub-tasks when either project may be shared. Give exactly one destination. The person approves this call, then the worker checks the task, both projects, the destination and who can see it.",
  error: SendFailure,
  input: takesOnly(
    Schema.Struct({
      ...Destination.fields,
      project_name: nameNow("current project"),
      title: nameNow("task"),
      to_name: optional(
        Schema.NonEmptyString,
        "The destination section's name or parent task's title. Omit for a project."
      ),
      to_project_name: nameNow("destination project"),
      visibility_now: visibilityNow("at the destination"),
    })
  ).check(
    oneDestination,
    Schema.makeFilter(
      ({
        project_id,
        to_name,
      }: {
        readonly project_id?: string;
        readonly to_name?: string;
      }) =>
        (project_id === undefined) === (to_name !== undefined) ||
        "give to_name only and always with section_id or parent_id"
    )
  ),
  onBehalf: "sends",
  output: Task,
  title: "Move a Todoist task into or out of a shared project",
});

export const describeMoveShared = Object.assign(
  describeContract(moveSharedTask),
  { title: "Describe a shared Todoist task move" }
);
