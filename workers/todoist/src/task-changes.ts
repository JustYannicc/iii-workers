// A task given to someone, and one deleted. Each waits for the person's approval, then checks the
// task is the one they read about.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { all, asAccount, below, heldTo, PAGE, quoted } from "./approved.ts";
import {
  assignTask,
  Collaborator,
  deleteTask,
  describeAssignTask,
  describeDeleteTask,
  page,
  Task,
} from "./contracts.ts";
import { taskAt } from "./places.ts";
import { todoist } from "./service.ts";

/** The open tasks of a project. */
const openIn = (account: string | undefined, project_id: string) =>
  all((cursor) =>
    todoist
      .send({
        account,
        method: "GET",
        path: "/api/v1/tasks",
        query: { cursor, limit: PAGE, project_id },
      })
      .pipe(todoist.as(page(Task)))
  );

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
          person?.name === assignee.name,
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
        .pipe(todoist.as(Task));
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

/** The task a call names, as the person reads it. */
const named = ({
  account,
  id,
  task_now,
}: Pick<typeof assignTask.input.Type, "account" | "id" | "task_now">) =>
  `the Todoist task ${quoted(task_now)} (${id}) of ${asAccount(account)}`;

export const describeDeleteTaskLive = implementDescription(
  describeDeleteTask,
  ({ sub_tasks, ...task }: typeof deleteTask.input.Type) => {
    const under =
      sub_tasks === 1
        ? "the open task below it"
        : `the ${sub_tasks} open tasks below it`;
    return `Delete ${named(task)} for good${sub_tasks === 0 ? "" : `, with ${under}`}, for everyone who shares it`;
  }
);

export const describeAssignTaskLive = implementDescription(
  describeAssignTask,
  ({ assignee, ...task }: typeof assignTask.input.Type) =>
    assignee === null
      ? `Take ${named(task)} from whoever it is assigned to`
      : `Assign ${named(task)} to ${quoted(assignee.name)} (${assignee.id}), whom Todoist tells`
);

export const taskChangesLive = [
  assignTaskLive,
  deleteTaskLive,
  describeAssignTaskLive,
  describeDeleteTaskLive,
] as const;
