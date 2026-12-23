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
import { inboxOf, notShared, taskAt } from "./places.ts";
import { todoist } from "./service.ts";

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
  taskAt(account, id)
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

// Each change as Todoist takes it, wherever the task is. What may call it is up to the caller: the
// functions below look whose project it is, those in shared.ts have the person's approval.
export const create = ({ account, ...fields }: typeof createTask.input.Type) =>
  Effect.gen(function* createIt() {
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
  });

export const update = ({
  account,
  id,
  ...fields
}: typeof updateTask.input.Type) =>
  todoist
    .send({
      account,
      body: given(fields),
      method: "POST",
      params: { task: id },
      path: "/api/v1/tasks/{task}",
    })
    .pipe(todoist.as(Task));

// Finishing, reopening and deleting a task answer with nothing; the task's id is handed back. The
// action's own segment is part of the template, never a param: a param is one encoded segment, so
// "/close" would go out as %2Fclose, and an empty one is refused.
const act =
  (method: "POST" | "DELETE", path: string) =>
  ({ account, id }: typeof closeTask.input.Type) =>
    todoist
      .send({ account, method, params: { task: id }, path })
      .pipe(Effect.as({ id }));

export const close = act("POST", "/api/v1/tasks/{task}/close");
export const reopen = act("POST", "/api/v1/tasks/{task}/reopen");

// A task without a place goes to the Inbox: that is looked at like any project, and named, so the
// task lands where it was looked.
export const createTaskLive = implement(createTask, (input) =>
  Effect.gen(function* createMine() {
    const { account, parent_id, project_id, section_id } = input;
    const placed =
      (project_id ?? section_id ?? parent_id) === undefined
        ? { ...input, project_id: yield* inboxOf(account) }
        : input;
    yield* notShared(
      account,
      { project_id: placed.project_id, section_id, task_id: parent_id },
      "todoist::tasks::create-shared"
    );
    return yield* create(placed);
  })
);

export const updateTaskLive = implement(updateTask, (input) =>
  notShared(
    input.account,
    { task_id: input.id },
    "todoist::tasks::update-shared"
  ).pipe(Effect.andThen(update(input)))
);

export const closeTaskLive = implement(closeTask, (input) =>
  notShared(
    input.account,
    { task_id: input.id },
    "todoist::tasks::close-shared"
  ).pipe(Effect.andThen(close(input)))
);

// Todoist gives a completed task by its id too, though its API description says only active ones,
// so where it was is known before it is reopened.
export const reopenTaskLive = implement(reopenTask, (input) =>
  notShared(
    input.account,
    { task_id: input.id },
    "todoist::tasks::reopen-shared"
  ).pipe(Effect.andThen(reopen(input)))
);

// Gone for good wherever the task is, so it has no variant of its own: it is always to be asked.
export const deleteTaskLive = implement(
  deleteTask,
  act("DELETE", "/api/v1/tasks/{task}")
);
