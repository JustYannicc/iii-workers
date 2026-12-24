/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What every event's poll shares: the cursor, which changes are new since it, reading back page
// by page to it, and the account the settings name. SimpleLogin's own times decide what is new,
// not the worker's clock.
import { Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { refusedPoll } from "iii-effect-adapters/changes";
import type { RestartReason } from "iii-effect-adapters/changes";
import type { Owner } from "iii-effect-adapters/owner";
import { ownerOf } from "removed-accounts";

import { note, service } from "./service.ts";
import { settings } from "./settings.ts";

// Where a poll left off: whose account, the newest SimpleLogin time (or notification id) it read,
// and the events already sent at exactly that second; null when every one there counts as sent,
// as after the first poll, which only marks where now is.
const Mark = Schema.Struct({
  account: Schema.String,
  at: Schema.Int,
  seen: Schema.NullOr(Schema.Array(Schema.String)),
});
export type Mark = typeof Mark.Type;
const Cursor = Schema.fromJsonString(Mark);

/** A change and the SimpleLogin time (or id) it is ordered by. */
export interface Found<C> {
  readonly change: C & { readonly event_id: string };
  readonly ts: number;
}

/**
 * Which of `found` are new since `mark`, oldest first, and the mark after this poll. `read` are
 * the other times the poll saw: the mark moves past them too, so the next poll reads less.
 */
export const advance = <C>(
  mark: Mark,
  found: readonly Found<C>[],
  read: readonly number[] = []
) => {
  const isNew = ({ change, ts }: Found<C>) =>
    ts > mark.at ||
    (ts === mark.at &&
      mark.seen !== null &&
      !mark.seen.includes(change.event_id));
  const at = Math.max(mark.at, ...read, ...found.map(({ ts }) => ts));
  const top = found.flatMap(({ change, ts }) =>
    ts === at ? [change.event_id] : []
  );
  let seen: readonly string[] | null = top;
  if (at === mark.at) {
    seen = mark.seen === null ? null : [...new Set([...mark.seen, ...top])];
  }
  return {
    changes: found
      .filter(isNew)
      .toSorted((a, b) => a.ts - b.ts)
      .map(({ change }) => change),
    mark: { account: mark.account, at, seen },
  };
};

export const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

// A poll reads back this many pages at most: past 100 changes in one tick, the oldest are missed.
const MAX_PAGES = 5;

/** One page of a list, and whether another follows it. */
export interface Page<A> {
  readonly items: readonly A[];
  readonly more: boolean;
}

/** Pages of `read` from the first, until one holds an item `older` than the mark, or the end. */
export const readBack = <A, E, R>(
  read: (page: number) => Effect.Effect<Page<A>, E, R>,
  older: (item: A) => boolean
) =>
  Effect.gen(function* readPages() {
    const all: A[] = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const { items, more } = yield* read(page);
      all.push(...items);
      if (!more || items.some(older)) {
        break;
      }
    }
    return all;
  });

/** The account the settings name, and the stored mark when it is that account's. */
export const begin = (stored: string | undefined) =>
  Effect.gen(function* beginPoll() {
    const { events_account } = yield* settings.get;
    const connected = yield* service
      .find(events_account === "" ? undefined : events_account)
      .pipe(Effect.mapError(refusedPoll));
    const { account } = connected;
    const decoded =
      stored === undefined
        ? undefined
        : yield* Schema.decodeEffect(Cursor)(stored).pipe(
            // A cursor from an older version: start again from now.
            Effect.orElseSucceed(constUndefined)
          );
    // Another account's mark says nothing about this one: start again from now, and say why.
    const mark = decoded?.account === account ? decoded : undefined;
    let restarted: RestartReason | undefined;
    if (stored !== undefined && mark === undefined) {
      restarted = decoded === undefined ? "token_dropped" : "account_changed";
    }
    return { account, mark, owner: ownerOf(connected), restarted };
  });

/** What changes() is handed, with ids and counts on the wide event. */
export const answer = <C>(
  event: string,
  { mark, owner }: { readonly mark: Mark; readonly owner: Owner | undefined },
  found: readonly C[],
  fresh: boolean,
  restarted?: RestartReason
) =>
  Effect.gen(function* answerPoll() {
    yield* note({ emitted: found.length, event, started_from_now: fresh });
    const answered = {
      changes: found,
      cursor: yield* Schema.encodeEffect(Cursor)(mark).pipe(Effect.orDie),
      owner,
    };
    return restarted === undefined ? answered : { ...answered, restarted };
  });
