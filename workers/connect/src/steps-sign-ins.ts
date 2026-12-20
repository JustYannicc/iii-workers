// The sign-ins in progress that a worker drives, one per service at a time, each the page's that
// started it. Held in memory and only as ids: which account, which page, which worker and the
// worker's id for it, never anything a step showed or a person typed. A connect that restarts has
// forgotten them, and the page that asks next is told to start again.
import { Clock, Context, Effect, Layer } from "effect";

import { Attempts, attemptsLive } from "./attempts.ts";
import type { Progress } from "./attempts.ts";

/**
 * How long a sign-in is held at most, from its start: as long as a worker keeps one nobody
 * finishes. Steps do not extend it, so a worker that keeps showing the same thing cannot keep a
 * page asking for ever.
 */
export const HELD_MS = 30 * 60 * 1000;

/** One sign-in in progress. */
export interface Held {
  readonly progress: Progress;
  readonly service: string;
  /** Who started it: the engine's name for the page's connection, and the page's own id. */
  readonly owner: string;
  readonly worker: string;
  /** The person named the account when they started it (a new account, or one again). */
  readonly named: boolean;
  account: string | undefined;
  /** The worker's id for it, once its first step answered. */
  signInId: string | undefined;
  /** How many steps were asked of the worker for it: only the latest one's answer moves it. */
  asked: number;
  until: number;
}

interface Holding {
  /** The sign-in in progress for a service, if one is held and has not run out. */
  readonly get: (service: string) => Effect.Effect<Held | undefined>;
  /** Holds a new sign-in for a service, in place of any other. */
  readonly hold: (
    held: Omit<Held, "progress" | "until" | "account" | "signInId" | "asked">
  ) => Effect.Effect<Held>;
  /** Whether this very sign-in is still the one held for its service. */
  readonly isHeld: (held: Held) => Effect.Effect<boolean>;
  /** Lets go of exactly this sign-in, when it is still the one held for its service. */
  readonly release: (held: Held) => Effect.Effect<void>;
}

export class StepSignIns extends Context.Service<StepSignIns, Holding>()(
  "connect/StepSignIns"
) {}

export const stepSignInsLayer = Layer.effect(
  StepSignIns,
  Effect.gen(function* holding() {
    const attempts = yield* Attempts;
    const held = new Map<string, Held>();
    return StepSignIns.of({
      get: (service) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => {
            const found = held.get(service);
            const live = found !== undefined && found.until > now;
            if (!live) {
              held.delete(service);
            }
            return live ? found : undefined;
          })
        ),
      hold: (given) =>
        Effect.gen(function* hold() {
          const now = yield* Clock.currentTimeMillis;
          const made: Held = {
            ...given,
            progress: yield* attempts.start(given.service, now + HELD_MS),
            account: undefined,
            asked: 0,
            signInId: undefined,
            until: now + HELD_MS,
          };
          held.set(given.service, made);
          return made;
        }),
      release: (one) =>
        Effect.sync(() => {
          if (held.get(one.service) === one) {
            held.delete(one.service);
          }
        }),
      isHeld: (one) => Effect.sync(() => held.get(one.service) === one),
    });
  })
).pipe(Layer.provide(attemptsLive));
