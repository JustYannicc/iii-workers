// The watches of one kind of thing in `state`, one record each, written by compare-and-set against
// exactly what was read: a record another version of the worker wrote, with a field more or less,
// can still be replaced.
import { Clock, Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import type { WireSchema } from "iii-effect/contract";
import { stateGet, stateList, stateSwap, stateTake } from "iii-effect/state";

import { Owner } from "./owner.ts";
import { recordOf } from "./watch-record.ts";
import type { WatchRecord } from "./watch-record.ts";

/** Another copy of the worker, or a call, wrote the record in between: read it and try again. */
export const LOST = "lost" as const;
const RACES = 5;

/** Runs `once` again while somebody else wrote the watch's record in between. */
export const untilWritten = <A, E, R>(
  watchId: string,
  once: Effect.Effect<A | typeof LOST, E, R>
) =>
  Effect.gen(function* tryAgain() {
    for (let race = 0; race < RACES; race += 1) {
      const done = yield* once;
      if (done !== LOST) {
        return done;
      }
    }
    return yield* Effect.die(
      new Error(`the watch ${watchId} kept changing while it was written`)
    );
  });

const KEPT_MS = 7 * 24 * 60 * 60 * 1000;

// What any version's record says of its end, for one this version cannot read otherwise.
const Remains = Schema.Struct({
  ended_at: Schema.optionalKey(Schema.Finite),
  expires_at: Schema.String,
  watch_id: Schema.String,
});
const remainsOf = Schema.decodeUnknownOption(Remains);
const ownedOf = Schema.decodeUnknownOption(
  Schema.Struct({ owner: Owner, watch_id: Schema.String })
);

/** What a key holds: as stored, and as a record when this version can read it. */
export interface Held<R> {
  readonly raw: Schema.Json;
  readonly record: R | undefined;
}

export const watchStore = <Thing, Snapshot, Event>(
  scope: string,
  kept: {
    readonly event: WireSchema<Event>;
    readonly snapshot: WireSchema<Snapshot>;
    readonly thing: WireSchema<Thing>;
  }
) => {
  type Record = WatchRecord<Thing, Snapshot, Event>;
  const codec = Schema.toCodecJson(
    recordOf<Thing, Snapshot, Event>(kept.thing, kept.snapshot, kept.event)
  );
  const decode = Schema.decodeUnknownOption(codec);
  const encode = Schema.encodeSync(codec);
  const asJson = Schema.decodeUnknownOption(Schema.Json);
  const heldIn = (stored: Schema.Json): Held<Record> => ({
    raw: stored,
    record: Option.getOrUndefined(decode(stored)),
  });

  const read = (key: string) =>
    call(stateGet, { key, scope }).pipe(
      Effect.map((stored) =>
        heldIn(Option.getOrElse(asJson(stored), () => null))
      )
    );

  /** Writes `next` if the key still holds what `held` read; what it holds then, or undefined. */
  const write = (next: Record, held: Held<Record>) => {
    const value = Option.getOrThrow(
      asJson(encode({ ...next, revision: next.revision + 1 }))
    );
    const place = { key: next.watch_id, scope, value };
    return call(
      stateSwap,
      held.raw === null ? place : { ...place, expected: held.raw }
    ).pipe(Effect.map(({ swapped }) => (swapped ? heldIn(value) : undefined)));
  };

  /**
   * Every watch still on, or ended with an event to send, and how many this version cannot read.
   * A watch goes a week after its end, whichever version wrote it.
   */
  const open = Effect.gen(function* openWatches() {
    const now = yield* Clock.currentTimeMillis;
    const stored = yield* call(stateList, { scope });
    for (const one of stored) {
      const remains = Option.getOrUndefined(remainsOf(one));
      const end = remains?.ended_at ?? Date.parse(remains?.expires_at ?? "");
      if (remains !== undefined && now - end > KEPT_MS) {
        yield* call(stateTake, { key: remains.watch_id, scope });
      }
    }
    const records = stored.flatMap((one) => Option.toArray(decode(one)));
    return {
      open: records.filter(
        (record) => record.status === "active" || record.owed !== undefined
      ),
      unknown: stored.length - records.length,
    };
  });

  /** Every watch whose record says which account it reads, whichever version wrote it. */
  const owned = call(stateList, { scope }).pipe(
    Effect.map((stored) =>
      stored.flatMap((one) =>
        Option.toArray(Option.all([ownedOf(one), asJson(one)])).map(
          ([found, raw]) => ({ ...found, held: heldIn(raw) })
        )
      )
    )
  );

  /** Deletes a watch of `owner`; one started anew meanwhile in another account stays. */
  const take = (key: string, owner: Owner) =>
    Effect.gen(function* takeOwned() {
      const { raw: expected } = yield* read(key);
      const now = Option.getOrUndefined(ownedOf(expected));
      if (now?.owner.account_id !== owner.account_id) {
        return;
      }
      const { swapped } = yield* call(stateSwap, {
        expected,
        key,
        scope,
        value: null,
      });
      if (swapped) {
        yield* call(stateTake, { key, scope });
      }
    });

  return { open, owned, read, take, write };
};
