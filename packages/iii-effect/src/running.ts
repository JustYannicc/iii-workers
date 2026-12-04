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
  readonly fiber: Fiber.Fiber<unknown, unknown>;
  readonly abandon: () => void;
}

export interface Running {
  /** Runs `fiber` and resolves with its exit, or an interruption once the worker stops waiting. */
  readonly track: (
    fiber: Fiber.Fiber<unknown, unknown>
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
            if (interruptibleNow(fiber)) {
              fiber.interruptUnsafe();
            }
          }
        }).pipe(
          Effect.repeat({ schedule: Schedule.spaced(POLL), until: settled })
        );
        yield* interruptWhenAllowed.pipe(Effect.timeoutOption(INTERRUPT_WAIT));
        for (const entry of entries) {
          entry.abandon();
        }
      }),
    track: async (fiber) => {
      const { promise, resolve } =
        Promise.withResolvers<Exit.Exit<unknown, unknown>>();
      const entry: Entry = {
        abandon: () => {
          entries.delete(entry);
          resolve(Exit.interrupt());
        },
        fiber,
      };
      entries.add(entry);
      fiber.addObserver((exit) => {
        if (entries.delete(entry)) {
          resolve(exit);
        }
      });
      return await promise;
    },
  };
};
