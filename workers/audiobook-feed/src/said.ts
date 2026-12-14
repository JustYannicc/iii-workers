// What a call that repeats (the five-minute tick, each sync's copies) says when it fails: the
// failure once, when it first happens or its reason changes, and once more when it clears, never
// the same failure on every repeat, and never nothing. Kept in this process's memory, by what the
// call is about; a restart says a failure that is still there once more.
import { Effect } from "effect";

const said = new Map<string, string>();

/**
 * Says `failure` as a warning on the current wide event when it is new for `about` or its reason
 * changed; answers whether it said it.
 */
export const sayFailure = (
  about: string,
  failure: { readonly message: string }
) =>
  Effect.suspend(() => {
    if (said.get(about) === failure.message) {
      return Effect.succeed(false);
    }
    said.set(about, failure.message);
    return Effect.logWarning(`${about} failed: ${failure.message}`).pipe(
      Effect.as(true)
    );
  });

/** Says that `about` works again, once, when it had failed; answers whether it said it. */
export const sayCleared = (about: string) =>
  Effect.suspend(() => {
    if (!said.has(about)) {
      return Effect.succeed(false);
    }
    said.delete(about);
    return Effect.logInfo(`${about} works again`).pipe(Effect.as(true));
  });

/** Runs a repeating call, saying its failure once per change instead of swallowing it. */
export const sayingFailures = <A, E extends { readonly message: string }, R>(
  about: string,
  effect: Effect.Effect<A, E, R>
) =>
  effect.pipe(
    Effect.matchEffect({
      onFailure: (failure) => sayFailure(about, failure),
      onSuccess: () => sayCleared(about),
    }),
    Effect.asVoid
  );
