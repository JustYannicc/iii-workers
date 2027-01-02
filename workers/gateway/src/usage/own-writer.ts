import { randomUUID } from "node:crypto";

import { Clock, Effect, FiberSet, Option, Queue } from "effect";
import { saidOnce } from "iii-effect";

import type { TurnFacts } from "../turn-contract.ts";
import { resolveHistoryIdKey } from "./history-id-key.ts";
import type { HistoryStore } from "./history-store.ts";
import { ownEvent, ownTurn } from "./own-event.ts";
import type { OwnTurn } from "./own-event.ts";
import type { Recording } from "./own-history.ts";

export type Destination = Pick<Recording, "source" | "zone">;

interface Waiting {
  readonly recording: Recording;
  readonly turn: OwnTurn;
}

const batchSize = 256;

/** One consumer owns the batch until SQLite answers. A retry keeps even a random id. */
export const ownWriter = (
  store: typeof HistoryStore.Service,
  destination: () => Destination | undefined,
  capacity = 10_000
) =>
  Effect.gen(function* writer() {
    const clock = yield* Clock.Clock;
    const wake = yield* Queue.sliding<undefined>(1);
    const pending: Waiting[] = [];
    let active: Recording | undefined;
    let saved: Recording | undefined;
    let dropped = 0;
    let closing = false;
    let writing = false;

    const current = () => {
      if (active && destination()?.source !== active.source) {
        active = undefined;
      }
      return active;
    };
    store.live.current = (source) => {
      const counting = current();
      if (!counting || counting !== saved || counting.source !== source) {
        return;
      }
      // While a batch is pending the last committed time still applies.
      return {
        run: counting.run,
        now: writing || pending.length ? 0 : clock.currentTimeMillisUnsafe(),
      };
    };

    const trim = () => {
      if (pending.length > capacity) {
        dropped += pending.splice(0, pending.length - capacity).length;
      }
    };
    const record = (target: Destination, facts: TurnFacts) => {
      const turn = ownTurn(facts, clock.currentTimeMillisUnsafe());
      if (!turn) {
        return;
      }
      const recording =
        current()?.source === target.source && active
          ? active
          : { ...target, run: randomUUID() };
      if (destination()?.source === target.source) {
        active = recording;
      }
      pending.push({ recording, turn });
      trim();
      Queue.offerUnsafe(wake, undefined);
    };

    const take = () => {
      const [first] = pending;
      if (!first) {
        return [];
      }
      let n = 1;
      while (n < batchSize && pending[n]?.recording === first.recording) {
        n += 1;
      }
      return pending.splice(0, n);
    };

    const flush = Effect.gen(function* writeBatch() {
      if (dropped) {
        // Never extend a span across an event we lost.
        const next = pending[0]?.recording;
        if (next) {
          const fresh = { ...next, run: randomUUID() };
          if (active === next) {
            active = fresh;
          }
          for (const [index, item] of pending.entries()) {
            if (item.recording === next) {
              pending[index] = { ...item, recording: fresh };
            }
          }
        }
        const lost = dropped;
        dropped = 0;
        yield* Effect.logWarning(
          `The gateway dropped ${lost} oldest turns waiting for the history file.`
        );
      }
      const batch = take();
      const recording = batch[0]?.recording ?? current();
      if (!recording) {
        return true;
      }
      writing = true;
      const through = pending[0]?.turn.at ?? clock.currentTimeMillisUnsafe();
      const result = yield* Effect.gen(function* write() {
        const key = yield* resolveHistoryIdKey();
        const events = batch.map(({ turn }) => ownEvent(key, turn));
        return yield* store.withKey(key)("saveOwn", recording, events, through);
      }).pipe(saidOnce("saving model turns to the gateway history"));
      writing = false;
      if (Option.isNone(result)) {
        pending.unshift(...batch);
        trim();
        return false;
      }
      saved = recording;
      return true;
    });

    const run = Effect.gen(function* writeTurns() {
      for (;;) {
        if (!pending.length && !closing) {
          yield* Queue.take(wake).pipe(Effect.timeoutOption("2 minutes"));
        }
        Queue.takeUnsafe(wake);
        const ok = yield* flush;
        if (!ok) {
          yield* Effect.sleep("250 millis");
        } else if (closing && !pending.length) {
          return;
        }
      }
    });
    return {
      record,
      run,
      flush,
      close: () => {
        closing = true;
        Queue.offerUnsafe(wake, undefined);
      },
    };
  });

export const startOwnWriter = (
  store: typeof HistoryStore.Service,
  destination: () => Destination | undefined,
  records: FiberSet.FiberSet
) =>
  Effect.gen(function* start() {
    const writer = yield* ownWriter(store, destination);
    yield* FiberSet.run(records, writer.run);
    // Registered after the records' drain and before the listener and HTTP handoffs.
    yield* Effect.addFinalizer(() => Effect.sync(writer.close));
    return writer.record;
  });
