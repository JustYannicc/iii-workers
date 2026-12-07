// Waiting in tests for the thing itself rather than for a pause: iii-effect's `waitFor`, under the
// names these tests use, and a real pause that passes on `TestClock` too.
import { Effect } from "effect";
import { waitFor } from "iii-effect";

/** A real pause, outside Effect's Clock, so it passes on `TestClock` too. */
export const realSleep = (millis: number) =>
  Effect.callback<undefined>((resume) => {
    const timer = setTimeout(() => {
      resume(Effect.undefined);
    }, millis);
    return Effect.sync(() => {
      clearTimeout(timer);
    });
  });

/** Succeeds as soon as `condition` holds; dies after 30 seconds, failing the test, showing `seen`. */
export const until = (
  what: string,
  condition: (() => boolean) | Effect.Effect<boolean>,
  seen?: () => unknown
): Effect.Effect<void> =>
  waitFor(what, condition, seen === undefined ? {} : { seen });

/** `until` for tests written with promises. */
export const untilAsync = async (
  what: string,
  condition: () => boolean,
  seen?: () => unknown
) => {
  await Effect.runPromise(until(what, condition, seen));
};
