// A task given to someone, and one deleted. Each waits for the person's approval, then checks the
// task is the one they read about.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { all, below, heldTo, openIn, PAGE } from "./approved.ts";
import {
  assignTask,
  Collaborator,
  deleteTask,
  describeAssignTask,
  describeDeleteTask,
  page,
} from "./contracts.ts";
import { taskAt } from "./places.ts";
import { todoist } from "./service.ts";
import { linkedTask, TaskAnswer } from "./shapes.ts";
import { isReadable } from "./task-contracts.ts";
import { addressSaid, fitted, quoted, whole } from "./words.ts";
import type { Way } from "./words.ts";

export const assignTaskLive = implement(
  assignTask,
  ({ account, assignee, id, task_now }) =>
    Effect.gen(function* assigning() {
      yield* requirePersonApproval(assignTask);
      const { content, project_id } = yield* taskAt(account, id);
      yield* heldTo("task", id, content === task_now);
      if (assignee !== null) {
        const people = yield* all((cursor) =>
          todoist
            .send({
              account,
              method: "GET",
              params: { project: project_id },
              path: "/api/v1/projects/{project}/collaborators",
              query: { cursor, limit: PAGE },
            })
            .pipe(todoist.as(page(Collaborator)))
        );
        const person = people.find((one) => one.id === assignee.id);
        yield* heldTo(
          "person",
          assignee.id,
          person?.name === assignee.name && person.email === assignee.email,
          "not_among_collaborators"
        );
      }
      return yield* todoist
        .send({
          account,
          // Todoist takes the user's id as a number here.
          body: { assignee_id: assignee === null ? null : Number(assignee.id) },
          method: "POST",
          params: { task: id },
          path: "/api/v1/tasks/{task}",
        })
        .pipe(todoist.as(TaskAnswer), Effect.map(linkedTask));
    })
);

export const deleteTaskLive = implement(
  deleteTask,
  ({ account, id, sub_tasks, task_now }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteTask);
      const task = yield* taskAt(account, id);
      yield* heldTo("task", id, task.content === task_now);
      const under = below(id, yield* openIn(account, task.project_id));
      yield* heldTo("task", id, under.length === sub_tasks, "sub_tasks_differ");
      yield* todoist.send({
        account,
        method: "DELETE",
        params: { task: id },
        path: "/api/v1/tasks/{task}",
      });
      return { id };
    })
);

/** What goes along with a deleted task: the open ones by number, the completed ones uncounted. */
const under = (sub_tasks: number) => {
  if (sub_tasks === 0) {
    return "any completed tasks below it";
  }
  return `the ${sub_tasks === 1 ? "open task" : `${sub_tasks} open tasks`} and any completed ones below it`;
};

export const describeDeleteTaskLive = implementDescription(
  describeDeleteTask,
  ({ account, id, sub_tasks, task_now }: typeof deleteTask.input.Type) =>
    fitted(
      (most) =>
        `Delete the Todoist task ${quoted(task_now, most)} for good, for everyone who shares it, with ${under(sub_tasks)}`,
      account,
      id
    )
);

/** What the person reads of a task that goes to somebody or nobody, the clearest words first. */
const givenLines = (
  task_now: string,
  assignee: (typeof assignTask.input.Type)["assignee"]
): readonly Way[] => {
  if (assignee === null) {
    return [
      (most) =>
        `Take the Todoist task ${quoted(task_now, most)} from whoever has it. Todoist may tell whoever has or made it`,
    ];
  }
  const who = (most: number) =>
    `${whole(assignee.name)}, ${addressSaid(assignee.email, most)}`;
  return [
    (most) =>
      `Take the Todoist task ${quoted(task_now, most)} from whoever has it and assign it to ${who(most)}. Todoist tells them, and maybe whoever had or made it`,
    (most) =>
      `Give the Todoist task ${quoted(task_now, most)} to ${who(most)} instead. Told: them, maybe whoever had or made it`,
  ];
};

// Whom it goes to is shown whole. The contract refuses a name and email the line has no room for, but
// only once the person was asked, so their line says that it will. Whoever has the task loses it, which
// the shorter words say by "instead".
export const describeAssignTaskLive = implementDescription(
  describeAssignTask,
  ({ account, assignee, id, task_now }: typeof assignTask.input.Type) =>
    isReadable(assignee)
      ? fitted(givenLines(task_now, assignee), account, id)
      : "Too long a name and email to show: this will be refused"
);

export const taskChangesLive = [
  assignTaskLive,
  deleteTaskLive,
  describeAssignTaskLive,
  describeDeleteTaskLive,
] as const;
