// Trying again for a while. It ends by the clock and not by a count, since a try may itself wait long,
// and repeat, before it fails.
import { Clock, Effect, Schedule } from "effect";

/** How long after its first try something may be tried once more. */
const TRIED_FOR = 10_000_000_000n;

/** Tries again, a second apart and for ten seconds, while a failure is one that `mayPass`. */
export const triedAgain =
  <E>(mayPass: (failure: E) => boolean) =>
  <A, R>(once: Effect.Effect<A, E, R>) =>
    Effect.gen(function* trying() {
      const began = yield* Clock.monotonicTimeNanos;
      return yield* once.pipe(
        Effect.retry({
          schedule: Schedule.spaced("1 second"),
          while: (failure) =>
            Clock.monotonicTimeNanos.pipe(
              Effect.map((now) => mayPass(failure) && now - began < TRIED_FOR)
            ),
        })
      );
    });
