// The invocations a `serve` is running, and how they end when it closes: the grace to finish,
// then interruption, then a deadline after which the worker stops waiting.
import type { Fiber } from "effect";
import { Duration, Effect, Exit, Schedule } from "effect";

/** How long past the grace an invocation in an uninterruptible region may still finish. */
export const INTERRUPT_WAIT = Duration.seconds(1);
const POLL = Duration.millis(10);

// Effect keeps whether a fiber may be interrupted right now on the fiber; not in its types.
const interruptibleNow = (fiber: Fiber.Fiber<unknown, unknown>) =>
  Reflect.get(fiber, "interruptible") !== false;

interface Entry {
  /** Unset while `start` runs the fiber's first synchronous step. */
  fiber: Fiber.Fiber<unknown, unknown> | undefined;
  readonly abandon: () => Promise<void>;
}

export interface Running {
  /**
   * Starts a fiber and resolves with its exit, or an interruption once the worker stops waiting;
   * then `abandoned` runs, and the drain waits for it. The entry exists before `start` runs the
   * fiber's first synchronous step, so a close that step causes still waits for it and interrupts
   * it once `start` has returned.
   */
  readonly track: (
    start: () => Fiber.Fiber<unknown, unknown>,
    abandoned?: () => Promise<void>
  ) => Promise<Exit.Exit<unknown, unknown>>;
  /**
   * Lets the running invocations finish for `grace`; then interrupts each one as soon as it may
   * be interrupted (one in an uninterruptible region finishes it, and its result reaches its
   * caller); after `INTERRUPT_WAIT` more, answers the rest as interrupted and returns.
   */
  readonly drain: (grace: Duration.Duration) => Effect.Effect<void>;
}

export const makeRunning = (): Running => {
  const entries = new Set<Entry>();
  const settled = () => entries.size === 0;
  const awaitSettled = Effect.void.pipe(
    Effect.repeat({ schedule: Schedule.spaced(POLL), until: settled })
  );
  return {
    drain: (grace) =>
      Effect.gen(function* drainRunning() {
        yield* awaitSettled.pipe(Effect.timeoutOption(grace));
        const interruptWhenAllowed = Effect.sync(() => {
          for (const { fiber } of entries) {
            if (fiber !== undefined && interruptibleNow(fiber)) {
              fiber.interruptUnsafe();
            }
          }
        }).pipe(
          Effect.repeat({ schedule: Schedule.spaced(POLL), until: settled })
        );
        yield* interruptWhenAllowed.pipe(Effect.timeoutOption(INTERRUPT_WAIT));
        const left = [...entries];
        yield* Effect.promise(
          async () =>
            await Promise.all(
              left.map(async (entry) => {
                await entry.abandon();
              })
            )
        );
      }),
    track: async (start, abandoned) => {
      const { promise, resolve } =
        Promise.withResolvers<Exit.Exit<unknown, unknown>>();
      const entry: Entry = {
        abandon: async () => {
          entries.delete(entry);
          resolve(Exit.interrupt());
          await abandoned?.();
        },
        fiber: undefined,
      };
      entries.add(entry);
      let fiber: Fiber.Fiber<unknown, unknown>;
      try {
        fiber = start();
      } catch (error) {
        entries.delete(entry);
        throw error;
      }
      entry.fiber = fiber;
      fiber.addObserver((exit) => {
        if (entries.delete(entry)) {
          resolve(exit);
        }
      });
      return await promise;
    },
  };
};
