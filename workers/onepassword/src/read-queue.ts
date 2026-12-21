import { Effect, Semaphore } from "effect";

import { StoreFailed } from "./failures.ts";

export const readQueue = () => {
  const slots = Semaphore.makeUnsafe(4);
  let completed = 0;
  const settled = Effect.sync(() => {
    completed += 1;
  });

  // Give a draining queue up to the default secrets backend timeout. Stop
  // halfway through if no read has finished. Never time out the SDK promise
  // itself, which would release a slot while the request was still in flight.
  const stalled = Effect.gen(function* waitForProgress() {
    const before = completed;
    yield* Effect.sleep("4 seconds");
    if (completed !== before) {
      yield* Effect.sleep("4 seconds");
    }
    return yield* new StoreFailed({ kind: "other" });
  });

  const run = <A>(request: Effect.Effect<A, StoreFailed>) =>
    slots
      .takeScoped(1)
      .pipe(
        Effect.raceFirst(stalled),
        Effect.andThen(request.pipe(Effect.ensuring(settled))),
        Effect.scoped
      );

  return { run, slots };
};
