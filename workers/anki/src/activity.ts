// Times trigger work in this process. The comparison for a due event survives a restart.
import { createHash } from "node:crypto";

import { Context, Effect, Layer, Ref, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateSet } from "iii-effect/state";

import { machine } from "./machine.ts";

export interface Times {
  /** Milliseconds since the epoch; 0 for never. */
  readonly wrote: number;
  readonly synced: number;
  readonly failed: number;
  readonly checked: number;
}

const DueSnapshot = Schema.Struct({
  decks: Schema.Record(Schema.String, Schema.Boolean),
  today: Schema.Int,
});
type Snapshot = typeof DueSnapshot.Type;

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const collectionKey = () => {
  const { account, folder } = machine();
  return digest(JSON.stringify([folder, account]));
};

/** The shared state holds no folder, account, deck name, id or card counts. */
export const deckKeys = () => {
  const key = collectionKey();
  return (id: number) => digest(`${key}:${id}`);
};

export class Activity extends Context.Service<
  Activity,
  {
    readonly stamp: (key: keyof Times) => Effect.Effect<void>;
    readonly times: Effect.Effect<Times>;
    readonly swap: (
      now: Snapshot
    ) => Effect.Effect<Snapshot | undefined, never, IIIWorker>;
  }
>()("anki/Activity") {}

export const activityLive = Layer.effect(
  Activity,
  Effect.gen(function* activity() {
    const times = yield* Ref.make<Times>({
      checked: 0,
      failed: 0,
      synced: 0,
      wrote: 0,
    });
    const last = yield* Ref.make<Snapshot | undefined>(undefined);
    return {
      stamp: (key) =>
        Ref.update(times, (current) => ({ ...current, [key]: Date.now() })),
      swap: (now) =>
        Effect.gen(function* swap() {
          const prior = yield* Ref.getAndSet(last, now);
          const saved = yield* call(stateSet, {
            key: collectionKey(),
            scope: "anki-due",
            value: now,
          }).pipe(
            Effect.map(({ old_value }) =>
              Schema.is(DueSnapshot)(old_value) ? old_value : undefined
            ),
            Effect.catchTag("CallFailed", ({ code }) =>
              Effect.as(
                Effect.logWarning(`Due check kept in memory only (${code})`),
                undefined
              )
            )
          );
          return prior ?? saved;
        }),
      times: Ref.get(times),
    };
  })
);
