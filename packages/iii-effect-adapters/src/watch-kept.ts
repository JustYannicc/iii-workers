// What a worker keeps about its watches goes when the person removes the account they read. A chat
// that still follows something there is told so first: its watch would else end without a word.
import { Clock, Effect } from "effect";
import type { CallFailed } from "iii-effect/contract";

import type { Kept } from "./owner.ts";
import type { WatchItem } from "./watch-contract.ts";
import type { Outcome } from "./watch-pass.ts";
import { ended, untoldOf } from "./watch-record.ts";
import type { WatchRecord } from "./watch-record.ts";
import type { Held, watchStore } from "./watch-store.ts";

/** The records of a watch, for `forgetsRemoved` of package removed-accounts. */
export const keptOf = <
  Thing,
  Snapshot,
  Event extends { readonly items: readonly WatchItem[] },
  R,
>({
  owing,
  send,
  store,
}: {
  /** The record with the event that tells `items`, still to be sent. */
  readonly owing: (
    record: WatchRecord<Thing, Snapshot, Event>,
    items: readonly WatchItem[]
  ) => WatchRecord<Thing, Snapshot, Event>;
  /** Sends the event a record owes, if somebody is there. */
  readonly send: (
    record: WatchRecord<Thing, Snapshot, Event>,
    held: Held<WatchRecord<Thing, Snapshot, Event>>
  ) => Effect.Effect<Outcome, CallFailed, R>;
  readonly store: ReturnType<typeof watchStore<Thing, Snapshot, Event>>;
}): Kept<R | Effect.Services<typeof store.owned>> => {
  /** Tells whoever still follows it that the watch is over; whether the record can go. */
  const tellLast = (held: Held<WatchRecord<Thing, Snapshot, Event>>) =>
    Effect.gen(function* tellLastEvent() {
      const { record } = held;
      if (record === undefined) {
        return true;
      }
      if (record.status !== "active") {
        return (yield* send(record, held)) !== "failed";
      }
      const now = yield* Clock.currentTimeMillis;
      const over = ended({ ...record, untold: [] }, "unreadable", now);
      const written = yield* store.write(owing(over, untoldOf(record)), held);
      return (
        written?.record !== undefined &&
        (yield* send(written.record, written)) !== "failed"
      );
    });

  return {
    forget: ({ account_id }) =>
      Effect.gen(function* forgetAccount() {
        for (const { held, owner, watch_id } of yield* store.owned) {
          // One whose event did not go out stays, and is asked about again soon.
          if (owner.account_id === account_id && (yield* tellLast(held))) {
            yield* store.take(watch_id, owner);
          }
        }
      }),
    owners: store.owned.pipe(
      Effect.map((found) => found.map(({ owner }) => owner))
    ),
  };
};
