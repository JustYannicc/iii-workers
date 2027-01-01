// An item created, changed or deleted, as the event `sample-service::on-item-changed`. The service
// cannot reach the engine with a webhook, so the worker asks it what changed since its cursor,
// once per account each tick, while something observes the event: `changes()` does the rest.
import { Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";
import { changes, refusedPoll } from "iii-effect-adapters/changes";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import { onAccountRemoved, itemChanged } from "./contracts.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

// The service's change feed: ids and what happened, and where the next question starts. Asked
// without a cursor, it answers only where now is.
const Feed = Schema.Struct({
  changes: Schema.Array(
    Schema.Struct({
      at: Schema.String,
      id: Schema.String,
      kind: Schema.Literals(["created", "changed", "deleted"]),
    })
  ),
  cursor: Schema.String,
});

/** One poll: one request, from the stored cursor. A refusal backs the loop off. */
const pollItems = (cursor: string | undefined, account: string) =>
  Effect.gen(function* askForChanges() {
    const log = yield* EvlogLogger;
    // The account it is asked for, so its cursor goes when the person removes it.
    const connected = yield* service
      .find(account)
      .pipe(Effect.mapError(refusedPoll));
    const feed = yield* service
      .send({
        account: connected.account,
        method: "GET",
        path: "/v1/items/changes",
        query: { cursor },
      })
      .pipe(service.as(Feed), Effect.mapError(refusedPoll));
    // Ids on the wide event, never what the items say.
    log.set({ items: { changed: feed.changes.map(({ id }) => id) } });
    return {
      changes: feed.changes.map(({ at, id, kind }) => ({
        account,
        at,
        // A record belongs to one account. Its change time only grows, even on deletion.
        event_id: JSON.stringify([account, id, at]),
        item_id: id,
        kind,
      })),
      cursor: feed.cursor,
      owner: ownerOf(connected),
    };
  });

// Every connected account. Read after the settings, as a worker with a setting for it would, so
// that the types ask for both: `service.connected` alone hides that `changes()` needs the settings.
const accounts = settings.get.pipe(Effect.flatMap(() => service.connected));

/** The event and the poll behind it: served by `itemEvents.layer`. */
export const itemEvents = changes({
  dueLimit: settings.get.pipe(Effect.map(({ due_limit }) => due_limit)),
  attempts: settings.get.pipe(
    Effect.map(({ event_attempts }) => event_attempts)
  ),
  event: itemChanged,
  every: settings.get.pipe(
    Effect.map(({ poll_seconds }) => `${poll_seconds} seconds` as const)
  ),
  keys: accounts,
  poll: pollItems,
});

/** What is kept about an account goes when the person removes it on Connections. */
export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [itemEvents.kept],
  service: service.service,
});
