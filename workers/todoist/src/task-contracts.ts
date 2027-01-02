// A task given to someone, and one deleted. Todoist tells whoever gets a task, and a deleted one is
// gone for everyone who shares it, so both run only on the person's approval of exactly that call
// (`onBehalf: "sends"`), in any project.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  refusedBy,
} from "person-approval/contract";
import { addressedInFew, takesOnly } from "person-approval/line";

import { ById, Done, nameNow, SendFailure } from "./fields.ts";
import { Task } from "./shapes.ts";
import { whole } from "./words.ts";

/**
 * How long a name and an email may be together, as the person reads them: more would not fit the 256
 * characters the gate shows, and whom a task goes to is never shortened.
 */
const SHOWN_WHOLE = 120;

/** A task by its id and its title now. */
const Named = { ...ById.fields, task_now: nameNow("task") };

export const deleteTask = defineFunction({
  title: "Delete a task",
  approvalDescribe: describeId({ id: "todoist::tasks::delete" }),
  description:
    "Deletes one task of a Todoist account for good, with its sub-tasks, open and completed, for everyone who shares it. It runs only after the person approves exactly this call. To finish a task, use todoist::tasks::close.",
  error: SendFailure,
  id: "todoist::tasks::delete",
  input: takesOnly(
    Schema.Struct({
      ...Named,
      sub_tasks: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "How many open tasks are below it, at any depth: parent_id in todoist::tasks::list says which. Completed ones go along uncounted, and the person reads that too. The person reads it when approving, and nothing changes when it is another number.",
      }),
    })
  ),
  onBehalf: "sends",
  output: Done,
});

const AssignInput = takesOnly(
  Schema.Struct({
    ...Named,
    assignee: Schema.NullOr(
      Schema.Struct({
        email: Schema.NonEmptyString,
        id: Schema.String.check(Schema.isPattern(/^[1-9]\d{0,14}$/u)),
        name: Schema.String,
      })
    ).annotate({
      description:
        "Who gets it: id, name and email exactly as todoist::collaborators::list gives them, or null for nobody. The person reads the name and the email when approving, and nothing changes when the id is someone else's.",
    }),
  })
);

/** Whether the person can read whole who gets it, with what is odd about the address. */
export const isReadable = (assignee: (typeof AssignInput.Type)["assignee"]) =>
  assignee === null ||
  whole(assignee.name).length + addressedInFew(assignee.email).length <=
    SHOWN_WHOLE;

export const assignTask = defineFunction({
  title: "Give a task to someone",
  approvalDescribe: describeId({ id: "todoist::tasks::assign" }),
  description:
    "Assigns one task in a shared project of a Todoist account to someone the project is shared with, or to nobody: whoever has it now no longer does. Todoist tells whoever gets it, and may tell whoever had or made it, so it runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "todoist::tasks::assign",
  input: AssignInput.check(
    Schema.makeFilter(
      ({ assignee }) =>
        isReadable(assignee) ||
        "the name and the email are too long for the person to read both whole, so this one has to be assigned in Todoist"
    )
  ),
  onBehalf: "sends",
  output: Task,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeDeleteTask = describeContract(deleteTask);
/** This one is asked for before the call is checked, so it takes whom the call refuses, to say so. */
export const describeAssignTask = describeContract(
  { ...assignTask, input: AssignInput },
  refusedBy(assignTask)
);
