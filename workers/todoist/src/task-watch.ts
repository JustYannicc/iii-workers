// The watch of one task: how it is read, and what about it is news.
import { Id } from "connect/service";
import { Clock, Effect, Schema } from "effect";
import { quotaPerAccount, watching } from "iii-effect-adapters/watch";
import type { Seen } from "iii-effect-adapters/watch";
import { ownerOf } from "removed-accounts";

import { readTask } from "./places.ts";
import { todoist } from "./service.ts";
import { settings } from "./settings.ts";
import { Due } from "./shapes.ts";
import { taskWatch } from "./task-watch-contracts.ts";
import type { TaskState, WatchedTask } from "./task-watch-contracts.ts";

const NOT_THERE = 404;
const DAY_MS = 24 * 60 * 60 * 1000;
// How far back a task that is no longer shown is looked for among the completed ones, and in how
// many pages of 200: a watch looks at least every hour or two, or ends.
const COMPLETED_DAYS = 7;
const MOST_PAGES = 5;

/** A task as far as a watch needs it: no title and no description. */
const WatchTask = Schema.Struct({
  added_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  checked: Schema.Boolean,
  completed_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  completed_count: Schema.optionalKey(Schema.Int),
  due: Schema.optionalKey(Schema.NullOr(Due)),
  is_deleted: Schema.optionalKey(Schema.Boolean),
  parent_id: Schema.optionalKey(Schema.NullOr(Id)),
  priority: Schema.Int,
  project_id: Id,
  section_id: Schema.optionalKey(Schema.NullOr(Id)),
  updated_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const stateOf = (
  task: typeof WatchTask.Type,
  named: { readonly account: string; readonly task_id: string }
): Seen<TaskState> => {
  const open = task.checked ? "completed" : "open";
  return {
    snapshot: {
      ...named,
      completed_count: task.completed_count ?? 0,
      due: task.due?.date ?? null,
      parent_id: task.parent_id ?? null,
      priority: task.priority,
      project_id: task.project_id,
      section_id: task.section_id ?? null,
      state: task.is_deleted === true ? "gone" : open,
    },
    version:
      task.updated_at ?? task.completed_at ?? task.added_at ?? "unchanged",
  };
};

const CompletedPage = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Id }))),
  next_cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** Whether Todoist lists the task among those completed in the last days, in `project` or in any. */
const wasCompleted = (account: string, id: string, project?: string) =>
  Effect.gen(function* lookAmongCompleted() {
    const now = yield* Clock.currentTimeMillis;
    let cursor: string | undefined;
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const found: typeof CompletedPage.Type = yield* todoist
        .send({
          account,
          method: "GET",
          path: "/api/v1/tasks/completed/by_completion_date",
          query: {
            cursor,
            limit: 200,
            project_id: project,
            since: new Date(now - COMPLETED_DAYS * DAY_MS).toISOString(),
            until: new Date(now + DAY_MS).toISOString(),
          },
        })
        .pipe(todoist.as(CompletedPage));
      if (found.items?.some((one) => one.id === id) === true) {
        return true;
      }
      if (found.next_cursor === undefined || found.next_cursor === null) {
        return false;
      }
      cursor = found.next_cursor;
    }
    return false;
  });

/**
 * The task now. Todoist answers a single task only while it is active, so one that was there and is
 * not found any more is looked for among the completed ones before it is called gone.
 */
export const lookAtTask = (
  { account, task_id }: WatchedTask,
  before: Seen<TaskState> | undefined
) =>
  Effect.gen(function* lookAtOne() {
    const named = {
      account: account ?? before?.snapshot.account ?? "",
      task_id,
    };
    const found = yield* readTask(account, task_id).pipe(
      todoist.as(WatchTask),
      Effect.catchIf(
        (error) =>
          before !== undefined &&
          error._tag === "ServiceRefused" &&
          error.status === NOT_THERE,
        () => Effect.void
      )
    );
    if (found !== undefined || before === undefined) {
      return found === undefined
        ? yield* Effect.die(new Error("a first look always has an answer"))
        : stateOf(found, named);
    }
    // First where it was, which is the short list; it may have been moved before it was completed.
    const completed =
      (yield* wasCompleted(
        named.account,
        task_id,
        before.snapshot.project_id
      )) || (yield* wasCompleted(named.account, task_id));
    const state = completed ? "completed" : "gone";
    return {
      snapshot: { ...before.snapshot, state },
      version: state,
    } satisfies Seen<TaskState>;
  });

/** What a person would act on. A new title or label is not: nothing about the work moved. */
export const taskNews = (told: TaskState, now: TaskState) => [
  // A repeating task somebody completed: its new day is part of that, not a change of plan.
  ...(told.completed_count < now.completed_count ? ["completed_once"] : []),
  ...(told.due === now.due || told.completed_count < now.completed_count
    ? []
    : ["rescheduled"]),
  ...(told.project_id === now.project_id && told.section_id === now.section_id
    ? []
    : ["moved"]),
  ...(told.priority === now.priority ? [] : ["priority_changed"]),
];

export const taskWatching = watching({
  contract: taskWatch,
  done: ({ state }) => (state === "open" ? undefined : state),
  every: settings.get.pipe(
    Effect.map(({ poll_seconds }) => `${poll_seconds} seconds` as const)
  ),
  look: lookAtTask,
  news: (told, now) => (now.state === "open" ? taskNews(told, now) : []),
  quota: quotaPerAccount(),
  withAccount: (thing) =>
    todoist.find(thing.account).pipe(
      Effect.map((found) => ({
        owner: ownerOf(found),
        thing: { ...thing, account: found.account },
      }))
    ),
});
