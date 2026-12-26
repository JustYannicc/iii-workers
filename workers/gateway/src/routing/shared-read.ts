// One read for everybody who waits. Its answer counts for a caller if the read
// began after they asked, or not long before they use it.
import { Clock, Deferred, Effect, Exit, Fiber } from "effect";

/** Counts what makes an earlier answer worthless at once, such as an account
 * changed through the pool. A read that began at another count
 * is never kept, however it ends. */
export const changeCount = () => {
  let count = 0;
  return {
    now: () => count,
    add: () => {
      count += 1;
    },
  };
};
export type ChangeCount = ReturnType<typeof changeCount>;

interface Keep<A> {
  /** From the start of the read until its answer is used. */
  readonly keepMs: number;
  readonly changes: Pick<ChangeCount, "now">;
  /** Whether an answer still holds at this wall clock. Always, if absent. */
  readonly holds?: ((answer: A, now: number) => boolean) | undefined;
  /** Whether a caller may take the answer of a read that was already running
   * when they asked, however long it takes and whether or not it succeeds. */
  readonly joins?: boolean | undefined;
}

interface Read<A, E> {
  readonly order: number;
  readonly change: number;
  readonly began: bigint;
  readonly result: Deferred.Deferred<A, E>;
  users: number;
  worker?: Fiber.Fiber<void>;
  ready: boolean;
}

type Selected = (ready: () => boolean) => void;

// Subscription and selection are one operation. Even a caller suspended
// before awaiting the answer keeps the same read alive. The last caller
// cancels the worker if the read hasn't already finished.
export const shareRead = <A, E, R>(
  source: Effect.Effect<A, E, R>,
  keep?: Keep<A>
) => {
  let pending: Read<A, E> | undefined;
  let last: { readonly read: Read<A, E>; readonly answer: A } | undefined;
  let completed: number | undefined;
  let started = 0;
  const joins = keep?.joins ?? true;
  const change = () => keep?.changes.now() ?? 0;
  const young = (read: Read<A, E>, answer: A, clock: Clock.Clock) =>
    keep !== undefined &&
    read.change === change() &&
    clock.monotonicTimeNanosUnsafe() - read.began <
      BigInt(keep.keepMs) * 1_000_000n &&
    keep.holds?.(answer, clock.currentTimeMillisUnsafe()) !== false;

  // Everybody left this read and it is still cleaning up. The next one starts
  // when it is gone. Whoever waits for that can leave as well.
  const left = Effect.suspend(() => {
    const leaving = pending;
    return leaving?.users === 0 && leaving.worker
      ? Fiber.await(leaving.worker).pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (pending === leaving) {
                pending = undefined;
              }
            })
          )
        )
      : Effect.void;
  });

  /** Nothing while the last read is still being left. */
  const subscribe = (current: boolean) =>
    Effect.gen(function* subscribeReader() {
      const clock = yield* Clock.Clock;
      const usable = () =>
        !current && last && young(last.read, last.answer, clock)
          ? last.read
          : undefined;
      const kept = usable();
      if (!kept && pending?.users === 0) {
        return;
      }
      const running = kept ?? pending;
      if (running) {
        running.users += 1;
        return running;
      }
      started += 1;
      const read: Read<A, E> = {
        order: started,
        change: change(),
        began: clock.monotonicTimeNanosUnsafe(),
        result: Deferred.makeUnsafe(),
        users: 1,
        ready: false,
      };
      pending = read;
      read.worker = yield* Effect.forkDetach(
        source.pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              // Clear before waking anyone. A later read must not inherit
              // this one's place in the fair rotation.
              if (pending === read) {
                pending = undefined;
                last = undefined;
                if (Exit.isSuccess(exit)) {
                  read.ready = true;
                  completed = Date.now();
                  if (young(read, exit.value, clock)) {
                    last = { read, answer: exit.value };
                  }
                }
              }
              Deferred.doneUnsafe(read.result, exit);
            })
          ),
          Effect.ignoreCause
        ),
        { startImmediately: true, uninterruptible: false }
      );
      return read;
    });
  const unsubscribe = (read: Read<A, E>) =>
    Effect.sync(() => {
      read.users -= 1;
      // Whoever leaves does not wait for its clean-up either.
      if (read.users === 0 && pending === read) {
        read.worker?.interruptUnsafe();
      }
    });

  const ask = (selected?: Selected, current = false): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      const before = started;
      const own = (read: Read<A, E>) =>
        read.order > before || (joins && read.change === change());
      const next: Effect.Effect<A, E, R> = Effect.acquireUseRelease(
        subscribe(current),
        (read) => {
          if (!read) {
            return Effect.as(left, undefined);
          }
          let accepted = false;
          selected?.(() => accepted || (read.ready && own(read)));
          return Effect.gen(function* takeAnswer() {
            const exit = yield* Effect.exit(Deferred.await(read.result));
            const clock = yield* Clock.Clock;
            accepted =
              own(read) ||
              (!current &&
                Exit.isSuccess(exit) &&
                young(read, exit.value, clock));
            return accepted ? exit : undefined;
          });
        },
        (read) => (read ? unsubscribe(read) : Effect.void)
      ).pipe(Effect.flatMap((exit) => exit ?? next));
      return next;
    });
  return {
    join: (selected?: Selected) => ask(selected),
    read: ask(),
    /** Never a kept answer: for whoever reports what a read found. */
    current: ask(undefined, true),
    lastSuccessAt: () => completed,
  };
};
