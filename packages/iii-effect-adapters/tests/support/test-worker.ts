// `testLayer` with a slow-call mode: `TEST_STATE_DELAY_MS=<n>` holds every call the layer sends
// for a random 0 to n ms of real time, so concurrent fibers and processes interleave in orders an
// in-memory call that answers at once never produces. Off by default.
import { Effect } from "effect";
import type { Layer, Duration } from "effect";
import { TestClock } from "effect/testing";
import { testLayer, waitFor } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";

import { realSleep } from "./wait.ts";

const delayMs = Number(process.env.TEST_STATE_DELAY_MS ?? 0);

/** Whether calls are held up on purpose in this run. */
export const slowCalls = Number.isFinite(delayMs) && delayMs > 0;

// Calls of every layer in this process that have not answered yet.
let inFlight = 0;

/** Calls sent by any `testWorker` in this process that have not answered yet. */
export const callsInFlight = () => inFlight;

/**
 * `testLayer(options)`, and in slow-call mode each call first waits a random real delay. The delay
 * comes before the test's own `intercept`, so a call interrupted while it waits never reaches it:
 * what a test counts or drops there is unchanged.
 */
export const testWorker = (
  options: TestLayerOptions = {}
): Layer.Layer<IIIWorker> => {
  const own = options.intercept ?? ((_call, proceed) => proceed);
  return testLayer({
    ...options,
    intercept: (made, proceed) =>
      Effect.suspend(() => {
        inFlight += 1;
        // Suspended, so the test's intercept sees the call only once the delay is over.
        const delayed = slowCalls
          ? Effect.andThen(
              realSleep(Math.floor(Math.random() * (delayMs + 1))),
              Effect.suspend(() => own(made, proceed))
            )
          : own(made, proceed);
        return Effect.ensuring(
          delayed,
          Effect.sync(() => {
            inFlight -= 1;
          })
        );
      }),
  });
};

/**
 * Moves `TestClock` on by `step` at a time until `done` holds, but only while no call is in flight:
 * a fiber the clock woke finishes its calls (real time in slow-call mode) before the clock moves
 * again, so it never falls behind the clock it reads.
 */
export const advanceUntil = (
  what: string,
  done: (() => boolean) | Effect.Effect<boolean>,
  step: Duration.Input
): Effect.Effect<void> => {
  const check = Effect.isEffect(done) ? done : Effect.sync(done);
  // Each poll of the wait moves the clock one step, unless a call is still on its way.
  const stepped = Effect.gen(function* stepClock() {
    if (yield* check) {
      return true;
    }
    if (inFlight === 0) {
      yield* TestClock.adjust(step);
    }
    return yield* check;
  });
  return waitFor(what, stepped, { seen: () => ({ callsInFlight: inFlight }) });
};
