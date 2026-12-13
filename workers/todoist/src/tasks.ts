import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  closeTask,
  createTask,
  deleteTask,
  getTask,
  listCompletedTasks,
  listTasks,
  page,
  reopenTask,
  Task,
  updateTask,
} from "./contracts.ts";
import { todoist } from "./service.ts";

const task = (id: string) => ({
  params: { task: id },
  path: `/api/v1/tasks/{task}`,
});

export const listTasksLive = implement(listTasks, (input) =>
  Effect.gen(function* listTasksHandler() {
    const log = yield* EvlogLogger;
    const { account, cursor, limit } = input;
    const found = yield* todoist
      .send(
        input.filter === undefined
          ? {
              account,
              method: "GET",
              path: "/api/v1/tasks",
              query: {
                cursor,
                label: input.label,
                limit,
                project_id: input.project_id,
                section_id: input.section_id,
              },
            }
          : {
              account,
              method: "GET",
              path: "/api/v1/tasks/filter",
              query: { cursor, limit, query: input.filter },
            }
      )
      .pipe(todoist.as(page(Task)));
    log.set({ todoist: { tasks: found.results.length } });
    return { next_cursor: found.next_cursor, tasks: found.results };
  })
);

export const getTaskLive = implement(getTask, ({ account, id }) =>
  todoist.send({ account, method: "GET", ...task(id) }).pipe(todoist.as(Task))
);

// Completed tasks come back under `items`, and the last page leaves `next_cursor` out.
const CompletedPage = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(Task)),
  next_cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const listCompletedTasksLive = implement(
  listCompletedTasks,
  ({ account, cursor, filter, limit, ...range }) =>
    Effect.gen(function* listCompletedTasksHandler() {
      const log = yield* EvlogLogger;
      const found = yield* todoist
        .send({
          account,
          method: "GET",
          path: "/api/v1/tasks/completed/by_completion_date",
          query: { cursor, filter_query: filter, limit, ...range },
        })
        .pipe(todoist.as(CompletedPage));
      const tasks = found.items ?? [];
      log.set({ todoist: { completed: tasks.length } });
      return { next_cursor: found.next_cursor ?? null, tasks };
    })
);

export const createTaskLive = implement(createTask, ({ account, ...fields }) =>
  Effect.gen(function* createTaskHandler() {
    const log = yield* EvlogLogger;
    const created = yield* todoist
      .send({
        account,
        body: given(fields),
        method: "POST",
        path: "/api/v1/tasks",
      })
      .pipe(todoist.as(Task));
    log.set({ todoist: { task: created.id } });
    return created;
  })
);

export const updateTaskLive = implement(
  updateTask,
  ({ account, id, ...fields }) =>
    todoist
      .send({
        account,
        body: given(fields),
        method: "POST",
        ...task(id),
      })
      .pipe(todoist.as(Task))
);

// Finishing, reopening and deleting a task answer with nothing; the task's id is handed back. The
// action's own segment is part of the template, never a param: a param is one encoded segment, so
// "/close" would go out as %2Fclose, and an empty one is refused.
const act =
  (method: "POST" | "DELETE", path: string) =>
  ({ account, id }: { readonly account?: string; readonly id: string }) =>
    todoist
      .send({ account, method, params: { task: id }, path })
      .pipe(Effect.as({ id }));

export const closeTaskLive = implement(
  closeTask,
  act("POST", "/api/v1/tasks/{task}/close")
);
export const reopenTaskLive = implement(
  reopenTask,
  act("POST", "/api/v1/tasks/{task}/reopen")
);
export const deleteTaskLive = implement(
  deleteTask,
  act("DELETE", "/api/v1/tasks/{task}")
);
