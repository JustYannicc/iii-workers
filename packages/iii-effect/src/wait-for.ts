// Waiting in tests for what they assert, never for a pause a loaded machine can outlast: a
// condition polled in real time, so it works whatever Clock the test runs on, `TestClock` too.
import { inspect } from "node:util";

import { Duration, Effect } from "effect";

/** How long `waitFor` waits by default: long enough that only a hang reaches it. */
const WITHIN: Duration.Input = "30 seconds";

/** A real pause, outside Effect's Clock, so it passes on `TestClock` too. */
const realSleep = (millis: number) =>
  Effect.callback<undefined>((resume) => {
    const timer = setTimeout(() => {
      resume(Effect.undefined);
    }, millis);
    return Effect.sync(() => {
      clearTimeout(timer);
    });
  });

export interface WaitForOptions {
  /** How long to wait before the test fails; 30 seconds when absent. */
  readonly within?: Duration.Input;
  /** What to show in the failure: the state the test was waiting on. */
  readonly seen?: () => unknown;
}

/**
 * Succeeds as soon as `done` holds, checked every millisecond of real time; after `within` it
 * dies naming `what` and showing `seen`. For tests: wait for what you assert, not for a time.
 */
export const waitFor = (
  what: string,
  done: (() => boolean) | Effect.Effect<boolean>,
  options: WaitForOptions = {}
): Effect.Effect<void> =>
  Effect.gen(function* waiting() {
    const limit = Duration.fromInputUnsafe(options.within ?? WITHIN);
    const deadline = Date.now() + Duration.toMillis(limit);
    const check = Effect.isEffect(done) ? done : Effect.sync(done);
    while (!(yield* check)) {
      if (Date.now() > deadline) {
        const seen =
          options.seen === undefined
            ? ""
            : `; saw ${inspect(options.seen(), { depth: 4 })}`;
        return yield* Effect.die(
          new Error(`waited ${Duration.format(limit)} for ${what}${seen}`)
        );
      }
      yield* realSleep(1);
    }
  });
