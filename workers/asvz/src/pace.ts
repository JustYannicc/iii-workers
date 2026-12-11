// A person's pace, held by the worker whatever calls it: one request to ASVZ at a time, and never
// two within a second of each other, counted from both the start and the end of the last. Every
// request this worker makes, public or signed in, takes a turn here, so a watcher, an agent and
// an automation calling at once still add up to one a second.
import { Clock, Context, Effect, Layer, Ref, Semaphore } from "effect";

/** At most one request to ASVZ a second. A constant: no setting or caller can lower it. */
export const GAP_MS = 1000;

export interface PaceShape {
  /** Waits until a request may go, then holds the turn while `request` runs. */
  readonly turn: <A, E, R>(
    request: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, R>;
}

export class Pace extends Context.Service<Pace, PaceShape>()("asvz/Pace") {}

/** The pace; tests pass a shorter gap so they need not wait seconds. */
export const paceLayer = (gapMs: number = GAP_MS) =>
  Layer.effect(
    Pace,
    Effect.gen(function* pace() {
      const oneAtATime = yield* Semaphore.make(1);
      const last = yield* Ref.make(Number.NEGATIVE_INFINITY);
      const now = Clock.currentTimeMillis;
      return {
        turn: (request) =>
          Effect.gen(function* taking() {
            const wait = (yield* Ref.get(last)) + gapMs - (yield* now);
            if (wait > 0) {
              yield* Effect.sleep(wait);
            }
            yield* Ref.set(last, yield* now);
            // The next gap counts from when this one ended too: a request that took long (or
            // timed out) is not followed at once.
            return yield* request.pipe(
              Effect.ensuring(
                now.pipe(Effect.flatMap((ended) => Ref.set(last, ended)))
              )
            );
          }).pipe(Semaphore.withPermits(oneAtATime, 1)),
      };
    })
  );
