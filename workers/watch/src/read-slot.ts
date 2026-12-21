import { Effect, Option, Semaphore } from "effect";

// All three handlers share one permit. Only the monitor may wait. Keep
// its reservation through the handoff, when the permit can briefly look
// free before the waiting fiber resumes.
export const readSlot = () => {
  const slot = Semaphore.makeUnsafe(1);
  let monitors = 0;
  return {
    page: <A, E, R, B>(read: Effect.Effect<A, E, R>, busy: B) =>
      Effect.suspend((): Effect.Effect<A, E | B, R> => {
        if (monitors > 0) {
          return Effect.fail(busy);
        }
        return slot
          .withPermitsIfAvailable(1)(read)
          .pipe(
            Effect.flatMap((result) =>
              Option.isSome(result)
                ? Effect.succeed(result.value)
                : Effect.fail(busy)
            )
          );
      }),
    monitor: <A, E, R>(read: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          monitors += 1;
        }),
        () => slot.withPermit(read),
        () =>
          Effect.sync(() => {
            monitors -= 1;
          })
      ),
  };
};
