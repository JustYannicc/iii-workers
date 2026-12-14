// A call that repeats says a failure once when it starts or changes, and once when it answers
// again; it never swallows one, and never says the same one each time.
import { Effect } from "effect";

/**
 * Says what happens to `what`: a warning when it starts failing or fails otherwise, and one info
 * line when it answers again; nothing while it goes on as it was. The failure itself is kept.
 */
export const sayingChanges = (what: string) => {
  let failing: string | undefined;
  return <A, E extends { readonly message: string }, R>(
    effect: Effect.Effect<A, E, R>
  ) =>
    effect.pipe(
      Effect.tap(() => {
        if (failing === undefined) {
          return Effect.void;
        }
        failing = undefined;
        return Effect.logInfo(`${what} answers again`);
      }),
      Effect.tapError(({ message }) => {
        if (message === failing) {
          return Effect.void;
        }
        failing = message;
        return Effect.logWarning(`${what} failed: ${message}`);
      })
    );
};
