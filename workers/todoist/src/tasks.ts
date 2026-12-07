import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import {
  closeTask,
  createTask,
  deleteTask,
  getTask,
  listTasks,
  page,
  reopenTask,
  Task,
  updateTask,
} from "./contracts.ts";
import { todoist } from "./service.ts";

const task = (id: string) => `/api/v1/tasks/${encodeURIComponent(id)}`;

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
  todoist
    .send({ account, method: "GET", path: task(id) })
    .pipe(todoist.as(Task))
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
        path: task(id),
      })
      .pipe(todoist.as(Task))
);

// Finishing, reopening and deleting a task answer with nothing; the task's id is handed back.
const act =
  (method: "POST" | "DELETE", suffix = "") =>
  ({ account, id }: { readonly account?: string; readonly id: string }) =>
    todoist
      .send({ account, method, path: `${task(id)}${suffix}` })
      .pipe(Effect.as({ id }));

export const closeTaskLive = implement(closeTask, act("POST", "/close"));
export const reopenTaskLive = implement(reopenTask, act("POST", "/reopen"));
export const deleteTaskLive = implement(deleteTask, act("DELETE"));
