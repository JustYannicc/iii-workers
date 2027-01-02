import { given, ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { was } from "./approved.ts";
import {
  closeTask,
  createTask,
  getTask,
  listCompletedTasks,
  listTasks,
  page,
  reopenTask,
  updateTask,
} from "./contracts.ts";
import type { Task } from "./contracts.ts";
import { taskAt, tellsNobody } from "./places.ts";
import { todoist } from "./service.ts";
import { linkedTask, TaskAnswer } from "./shapes.ts";

// Keep the refusal's status and code. A service's error text can echo the query.
const filterHint = (filter: string | undefined) =>
  Effect.mapError((refused: typeof todoist.Failure.Type) =>
    filter !== undefined &&
    refused instanceof ServiceRefused &&
    (refused.status === 400 || refused.status === 422)
      ? new ServiceRefused({
          ...given({
            code: refused.code,
            fields: refused.fields,
            may_have_run: refused.may_have_run,
            redirected_to: refused.redirected_to,
            retry_after: refused.retry_after,
            said: refused.said,
          }),
          reason:
            "Check the Todoist filter syntax and project or label names, then try again.",
          service: refused.service,
          status: refused.status,
        })
      : refused
  );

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
      .pipe(todoist.as(page(TaskAnswer)), filterHint(input.filter));
    log.set({ todoist: { tasks: found.results.length } });
    return {
      next_cursor: found.next_cursor,
      tasks: found.results.map(linkedTask),
    };
  })
);

export const getTaskLive = implement(getTask, ({ account, id }) =>
  taskAt(account, id)
);

// Completed tasks come back under `items`, and the last page leaves `next_cursor` out.
const CompletedPage = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(TaskAnswer)),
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
        .pipe(todoist.as(CompletedPage), filterHint(filter));
      const tasks = (found.items ?? []).map(linkedTask);
      log.set({ todoist: { completed: tasks.length } });
      return { next_cursor: found.next_cursor ?? null, tasks };
    })
);

/**
 * A task with an extra warning if Todoist assigned it unexpectedly. Creating and changing a task name
 * nobody. Todoist documents +name in a title for its Quick Add alone, not here
 * (https://developer.todoist.com/api/v1/), so should it give a task to someone all the same, the
 * answer and the wide event say so.
 */
const answered = (
  task: typeof Task.Type,
  heldBefore: string | null | undefined
) =>
  Effect.gen(function* sayWhoGotIt() {
    const holder = task.responsible_uid;
    if (holder === undefined || holder === null || holder === heldBefore) {
      return task;
    }
    const log = yield* EvlogLogger;
    log.set({ todoist: { given_to_someone: true, task: task.id } });
    log.warn("Todoist gave a task to someone the call did not name");
    return { ...task, given_to: holder };
  });

/** The fields of a task as Todoist takes them, which has a name of its own for a day with a time. */
const sendable = ({
  due_date: date,
  ...fields
}: Partial<Omit<typeof createTask.input.Type, "account">>) =>
  given({
    ...fields,
    ...(date?.includes("T") === true
      ? { due_datetime: date }
      : { due_date: date }),
  });

// Each change as Todoist takes it, wherever the task is. What may call it is up to the caller: the
// functions below look who would be told, those in shared.ts have the person's approval.
const create = ({ account, ...fields }: typeof createTask.input.Type) =>
  Effect.gen(function* createIt() {
    const log = yield* EvlogLogger;
    const created = yield* todoist
      .send({
        account,
        body: sendable(fields),
        method: "POST",
        path: "/api/v1/tasks",
      })
      .pipe(todoist.as(TaskAnswer), Effect.map(linkedTask));
    log.set({ todoist: { task: created.id } });
    return yield* answered(created, null);
  });

const update = ({ account, id, ...fields }: typeof updateTask.input.Type) =>
  Effect.gen(function* updateIt() {
    const now = yield* taskAt(account, id);
    const changed = yield* todoist
      .send({
        account,
        body: sendable(fields),
        method: "POST",
        params: { task: id },
        path: "/api/v1/tasks/{task}",
      })
      .pipe(todoist.as(TaskAnswer), Effect.map(linkedTask));
    return {
      ...(yield* answered(changed, now.responsible_uid)),
      before: given({
        content: was(fields, "content", now.content),
        description: was(fields, "description", now.description),
        due:
          (fields.due_date ?? fields.due_string) === undefined
            ? undefined
            : now.due,
        labels: was(fields, "labels", now.labels),
        priority: was(fields, "priority", now.priority),
      }),
    };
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

const finish = act("/api/v1/tasks/{task}/close");
/**
 * Completes a task. One that repeats moves to its next date instead, which reopening does not undo,
 * so its old one is handed back.
 */
export const close = (
  input: typeof closeTask.input.Type,
  due: (typeof Task.Type)["due"]
) =>
  finish(input).pipe(
    Effect.map((done) =>
      due?.is_recurring === true ? { ...done, before: { due } } : done
    )
  );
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
  ).pipe(Effect.flatMap(({ due }) => close(input, due)))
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
