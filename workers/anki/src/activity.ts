// What the minute tick needs to remember between rounds, in this process only: when the
// collection last changed here, last synced, last failed to sync and was last checked, and what was
// due at that check, so it knows which decks to raise events for.
import { Context, Effect, Layer, Ref } from "effect";

export interface Times {
  /** Milliseconds since the epoch; 0 for never. */
  readonly wrote: number;
  readonly synced: number;
  readonly failed: number;
  readonly checked: number;
}

export interface DeckDue {
  readonly id: number;
  readonly name: string;
  readonly new: number;
  readonly learning: number;
  readonly review: number;
  readonly reviewed_today: number;
}

/** What was due at a check: the collection's day number and each deck's counts. */
export interface Snapshot {
  readonly today: number;
  readonly decks: readonly DeckDue[];
}

export class Activity extends Context.Service<
  Activity,
  {
    readonly stamp: (key: keyof Times) => Effect.Effect<void>;
    readonly times: Effect.Effect<Times>;
    /** Keeps this check's snapshot and gives back the last one; undefined at the first check. */
    readonly swap: (now: Snapshot) => Effect.Effect<Snapshot | undefined>;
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
      swap: (now) => Ref.getAndSet(last, now),
      times: Ref.get(times),
    };
  })
);
