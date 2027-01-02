// A task created, changed, completed, reopened or deleted, as the event
// `todoist::on-task-changed`. Todoist cannot reach an engine on a private network with a webhook,
// so the worker asks Todoist's sync endpoint what changed since its last sync token, once a tick,
// while something observes the event.
import { Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";
import { changes, refusedPoll } from "iii-effect-adapters/changes";
import type { RestartReason } from "iii-effect-adapters/changes";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import { onAccountRemoved, taskChanged } from "./contracts.ts";
import type { TaskChange } from "./contracts.ts";
import { todoist } from "./service.ts";
import { settings } from "./settings.ts";
import { taskWatching } from "./task-watch.ts";

// What the sync endpoint answers about each task, as far as the event needs it. The task's
// content stays out: a subscriber reads it with todoist::tasks::get.
const SyncItem = Schema.Struct({
  added_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  checked: Schema.optionalKey(Schema.Boolean),
  completed_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  id: Schema.String,
  is_deleted: Schema.optionalKey(Schema.Boolean),
  project_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  updated_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const SyncAnswer = Schema.Struct({
  full_sync: Schema.optionalKey(Schema.Boolean),
  // When Todoist made a full answer: its own clock, the first poll's `since`.
  full_sync_date_utc: Schema.optionalKey(Schema.String),
  items: Schema.optionalKey(Schema.Array(SyncItem)),
  sync_token: Schema.String,
});

// The cursor: whose it is, Todoist's sync token, and the newest time Todoist had recorded when it
// was given, to tell a task added since then from one that only changed. Times are Todoist's own,
// so the worker's clock does not decide what is new.
const Cursor = Schema.fromJsonString(
  Schema.Struct({
    account: Schema.String,
    since: Schema.String,
    token: Schema.String,
  })
);

const after = (time: string | null | undefined, since: string) =>
  time !== null && time !== undefined && Date.parse(time) > Date.parse(since);

/** What happened to a task, from how it looks now and the newest time of the last sync. */
export const kindOf = (
  item: typeof SyncItem.Type,
  since: string
): TaskChange["kind"] => {
  // Several changes between two polls arrive as one: the most final of them names it.
  if (item.is_deleted === true) {
    return "deleted";
  }
  if (item.checked === true && after(item.completed_at, since)) {
    return "completed";
  }
  if (after(item.added_at, since)) {
    return "created";
  }
  // Reopened, moved, renamed, rescheduled: the sync says how it is now, not what was done to it.
  return "changed";
};

/**
 * The change's id: the account, the task and Todoist's own time of the task's last change, which
 * only grows, marked for a deletion, so a task deleted, restored and deleted again is deleted
 * twice. Never the sync token or the kind, which depend on what the cursor already covered: two
 * copies reading one token would raise one change under two ids. Undefined when Todoist gave no
 * time.
 */
export const eventIdOf = (item: typeof SyncItem.Type, account: string) => {
  const changed = item.updated_at ?? item.completed_at ?? item.added_at;
  const marked = item.is_deleted === true ? "deleted/" : "";
  return changed === null || changed === undefined
    ? undefined
    : `${account}/${item.id}/${marked}${changed}`;
};

const changeOf = (
  item: typeof SyncItem.Type,
  account: string,
  since: string,
  eventId: string
): TaskChange => {
  const kind = kindOf(item, since);
  const project = item.project_id ?? undefined;
  const recorded =
    (kind === "completed" ? item.completed_at : item.updated_at) ??
    item.added_at ??
    undefined;
  const change = {
    account,
    at: recorded ?? since,
    event_id: eventId,
    kind,
    task_id: item.id,
  } satisfies TaskChange;
  return project === undefined ? change : { ...change, project_id: project };
};

/** The newest time Todoist recorded on any of `items`, or `since` when none is newer. */
const newest = (items: readonly (typeof SyncItem.Type)[], since: string) => {
  let latest = since;
  for (const item of items) {
    for (const time of [item.added_at, item.updated_at, item.completed_at]) {
      if (
        time !== null &&
        time !== undefined &&
        Date.parse(time) > Date.parse(latest)
      ) {
        latest = time;
      }
    }
  }
  return latest;
};

/**
 * Why a stored cursor was not used: it was another account's, or Todoist answered its token with
 * everything (it dropped the token), or it is not a cursor this version reads.
 */
const restartReason = (
  stored: string | undefined,
  decoded: typeof Cursor.Type | undefined,
  account: string,
  fresh: boolean
): RestartReason | undefined => {
  if (stored === undefined || !fresh) {
    return undefined;
  }
  return decoded !== undefined && decoded.account !== account
    ? "account_changed"
    : "token_dropped";
};

/** One sync request for this account, from its own stored token. */
export const pollTasks = (stored: string | undefined, name: string) =>
  Effect.gen(function* syncTodoist() {
    const log = yield* EvlogLogger;
    const connected = yield* todoist
      .find(name)
      .pipe(Effect.mapError(refusedPoll));
    const { account } = connected;
    const decoded =
      stored === undefined
        ? undefined
        : yield* Schema.decodeEffect(Cursor)(stored).pipe(
            // A cursor from an older version: start again from now.
            Effect.orElseSucceed(constUndefined)
          );
    // Another account's token says nothing about this one's tasks: start again from now.
    const cursor = decoded?.account === account ? decoded : undefined;
    const answer = yield* todoist
      .send({
        account,
        body: { resource_types: ["items"], sync_token: cursor?.token ?? "*" },
        method: "POST",
        path: "/api/v1/sync",
        reads: true,
      })
      .pipe(todoist.as(SyncAnswer), Effect.mapError(refusedPoll));
    const items = answer.items ?? [];
    // A full answer holds every task, not what changed: like the first sync, it says where now is.
    const fresh = cursor === undefined || answer.full_sync === true;
    const since =
      cursor?.since ?? answer.full_sync_date_utc ?? new Date().toISOString();
    const unreadable: string[] = [];
    const found: TaskChange[] = [];
    if (!fresh) {
      for (const item of items) {
        const eventId = eventIdOf(item, account);
        if (eventId === undefined) {
          // No time of Todoist's to tell this change from the next: said, not raised.
          unreadable.push(item.id);
        } else {
          found.push(changeOf(item, account, since, eventId));
        }
      }
    }
    // Oldest first, as changes() hands them on: Todoist does not say in which order it answers.
    found.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const next = yield* Schema.encodeEffect(Cursor)({
      account,
      since: newest(items, since),
      token: answer.sync_token,
    }).pipe(Effect.orDie);
    const restarted = restartReason(stored, decoded, account, fresh);
    log.set({
      todoist: {
        account,
        changed: found.map(({ kind, task_id }) => `${task_id}:${kind}`),
        started_from_now: fresh,
      },
    });
    return {
      changes: found,
      cursor: next,
      owner: ownerOf(connected),
      restarted,
      unreadable,
    };
  });

/** The event and the poll behind it. */
export const taskEvents = changes({
  dueLimit: settings.get.pipe(Effect.map(({ due_limit }) => due_limit)),
  attempts: settings.get.pipe(
    Effect.map(({ event_attempts }) => event_attempts)
  ),
  event: taskChanged,
  every: settings.get.pipe(
    Effect.map(({ poll_seconds }) => `${poll_seconds} seconds` as const)
  ),
  // Read through the settings, so the type keeps both services the looks need.
  keys: settings.get.pipe(Effect.andThen(todoist.connected)),
  poll: pollTasks,
});

/** What is kept about an account goes when the person removes it on Connections. */
export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [taskEvents.kept, taskWatching.kept],
  service: todoist.service,
});
