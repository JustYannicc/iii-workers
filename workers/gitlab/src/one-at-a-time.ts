// A merge looks at its merge request first, and GitLab's merge takes neither the target branch nor the
// title that was read. So nothing this worker does changes the merge request between the two. Merges also
// go one after the other, since one a person approved may change what another one was judged by. What
// somebody does in GitLab in that moment, and what GitLab does by itself after another merge, nobody can
// hold off.
import { ServiceUnavailable } from "connect/service";
import { Effect, Semaphore } from "effect";

/**
 * How long one waits for each of the two, in seconds. A caller of this worker gives up after 30 by default,
 * and should not hear that while its merge still waits to go.
 */
export const WAITS = 10;

/** Runs this once `lock` is free, and fails without running it when that takes too long. */
const holding =
  (lock: Semaphore.Semaphore, other: string) =>
  <A, E, R>(
    self: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E | ServiceUnavailable, R> =>
    Effect.acquireUseRelease(
      lock.take(1).pipe(
        Effect.timeoutOrElse({
          duration: `${WAITS} seconds`,
          orElse: () =>
            Effect.fail(
              new ServiceUnavailable({
                reason: `${other} still runs after ${WAITS} seconds, and nothing was done. Read it again before you try once more`,
                service: "GitLab",
              })
            ),
        })
      ),
      () => self,
      () => lock.release(1)
    );

/** Two of different projects may share a lock, which only makes one wait a moment for the other. */
const SHARED = 32;
const LOCKS = new Map(
  Array.from({ length: SHARED }, (_, at) => [at, Semaphore.makeUnsafe(1)])
);
/** Runs this once no other merge or edit of a merge request of that number runs, and holds them off. */
export const alone =
  ({ iid }: { readonly iid: number }) =>
  <A, E, R>(self: Effect.Effect<A, E, R>) => {
    const lock = LOCKS.get(iid % SHARED);
    return lock === undefined
      ? Effect.die(new Error("a merge request's number is a whole one"))
      : holding(lock, "another merge or edit of a merge request")(self);
  };

/** Runs this once no other merge runs, whichever project it names, by whatever spelling. */
const oneByOne = holding(Semaphore.makeUnsafe(1), "another merge");

/**
 * For a merge: both. The merge request's own first, so that one which waits behind a slow edit of it holds
 * up no other merge meanwhile.
 */
export const asOneMerge =
  (mr: { readonly iid: number }) =>
  <A, E, R>(self: Effect.Effect<A, E, R>) =>
    self.pipe(oneByOne, alone(mr));
