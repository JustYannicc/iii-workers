import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  closeTask,
  createTask,
  getTask,
  listCompletedTasks,
  listTasks,
  page,
  reopenTask,
  Task,
  updateTask,
} from "./contracts.ts";
import { taskAt, tellsNobody } from "./places.ts";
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
// functions below look who would be told, those in shared.ts have the person's approval.
const create = ({ account, ...fields }: typeof createTask.input.Type) =>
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

const update = ({ account, id, ...fields }: typeof updateTask.input.Type) =>
  Effect.gen(function* updateIt() {
    const { content, description, due_date, due_string, labels } = fields;
    const dated = due_date !== undefined || due_string !== undefined;
    // Only what is replaced is handed back, and only then is the task read first.
    const before =
      dated || [content, description, labels].some((one) => one !== undefined)
        ? yield* taskAt(account, id).pipe(
            Effect.map((now) => ({
              before: given({
                content: content === undefined ? undefined : now.content,
                description:
                  description === undefined ? undefined : now.description,
                due: dated ? now.due : undefined,
                labels: labels === undefined ? undefined : now.labels,
              }),
            }))
          )
        : {};
    const changed = yield* todoist
      .send({
        account,
        body: given(fields),
        method: "POST",
        params: { task: id },
        path: "/api/v1/tasks/{task}",
      })
      .pipe(todoist.as(Task));
    return { ...changed, ...before };
  });

// Finishing and reopening a task answer with nothing; the task's id is handed back. The
// action's own segment is part of the template, never a param: a param is one encoded segment, so
// "/close" would go out as %2Fclose, and an empty one is refused.
const act =
  (path: string) =>
  ({ account, id }: typeof closeTask.input.Type) =>
    todoist
      .send({ account, method: "POST", params: { task: id }, path })
      .pipe(Effect.as({ id }));

export const close = act("/api/v1/tasks/{task}/close");
export const reopen = act("/api/v1/tasks/{task}/reopen");

// What others in a shared project may see and can be taken back runs; Todoist tells nobody of it.
export const createTaskLive = implement(createTask, create);
export const updateTaskLive = implement(updateTask, update);

export const closeTaskLive = implement(closeTask, (input) =>
  tellsNobody(
    input.account,
    input.id,
    "close",
    "todoist::tasks::close-shared"
  ).pipe(Effect.andThen(close(input)))
);

// Todoist gives a completed task by its id too, though its API description says only active ones,
// so whose it was is known before it is reopened.
export const reopenTaskLive = implement(reopenTask, (input) =>
  tellsNobody(
    input.account,
    input.id,
    "reopen",
    "todoist::tasks::reopen-shared"
  ).pipe(Effect.andThen(reopen(input)))
);
