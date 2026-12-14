// What a call that repeats (connect's ten-minute check, its start) says when it fails: once per
// change of what it says, and once when it works again, so a failure is never swallowed and a
// failure that lasts is not said every ten minutes.
import { Cause, Effect, Exit, Option } from "effect";

/** What each place last said failed, while it fails. */
const failing = new Map<string, string>();

/** A cause in one line: the failure's own message, which stays the same while it lasts. */
export const causeText = <E>(cause: Cause.Cause<E>): string => {
  const failure = Cause.squash(cause);
  return failure instanceof Error ? failure.message : String(failure);
};

/**
 * Says what `place` found: a warning when it fails with something it did not say last time, a
 * line when it works again after failing, and nothing when nothing changed.
 */
export const sayOnChange = (place: string, failure: string | undefined) =>
  Effect.suspend(() => {
    const before = failing.get(place);
    if (failure === before) {
      return Effect.void;
    }
    if (failure === undefined) {
      failing.delete(place);
      return Effect.logInfo(`${place} works again`);
    }
    failing.set(place, failure);
    return Effect.logWarning(`${place} failed: ${failure}`);
  });

/**
 * Runs `effect`, saying its failure once per change (and its recovery) under `place`, and answers
 * its value, or none when it failed.
 */
export const saidOnce = <A, E, R>(
  place: string,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<Option.Option<A>, never, R> =>
  Effect.gen(function* said() {
    const exit = yield* Effect.exit(effect);
    yield* sayOnChange(
      place,
      Exit.isFailure(exit) ? causeText(exit.cause) : undefined
    );
    return Exit.isSuccess(exit) ? Option.some(exit.value) : Option.none<A>();
  });
