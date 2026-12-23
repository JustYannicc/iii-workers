// A task given to someone, and one deleted. Todoist tells whoever gets a task, and a deleted one is
// gone for everyone who shares it, so both run only on the person's approval of exactly that call
// (`onBehalf: "sends"`), in any project.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ById, Done, nameNow, SendFailure } from "./fields.ts";
import { Task } from "./shapes.ts";

/** A task by its id and its title now. */
const Named = { ...ById.fields, task_now: nameNow("task") };

export const deleteTask = defineFunction({
  approvalDescribe: describeId({ id: "todoist::tasks::delete" }),
  description:
    "Deletes one task of a Todoist account for good, with its sub-tasks, for everyone who shares it. It runs only after the person approves exactly this call. To finish a task, use todoist::tasks::close.",
  error: SendFailure,
  id: "todoist::tasks::delete",
  input: Schema.Struct({
    ...Named,
    sub_tasks: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "How many open tasks are below it, at any depth: parent_id in todoist::tasks::list says which. The person reads it when approving, and nothing changes when it is another number.",
    }),
  }),
  onBehalf: "sends",
  output: Done,
});

export const assignTask = defineFunction({
  approvalDescribe: describeId({ id: "todoist::tasks::assign" }),
  description:
    "Assigns one task in a shared project of a Todoist account to someone the project is shared with, or to nobody. Todoist tells them, so it runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "todoist::tasks::assign",
  input: Schema.Struct({
    ...Named,
    assignee: Schema.NullOr(
      Schema.Struct({
        id: Schema.String.check(Schema.isPattern(/^[1-9]\d{0,14}$/u)),
        name: Schema.String,
      })
    ).annotate({
      description:
        "Who gets it: id and name exactly as todoist::collaborators::list gives them, or null for nobody. The person reads the name when approving, and nothing changes when the id is someone else's.",
    }),
  }),
  onBehalf: "sends",
  output: Task,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeDeleteTask = describeContract(deleteTask);
export const describeAssignTask = describeContract(assignTask);
