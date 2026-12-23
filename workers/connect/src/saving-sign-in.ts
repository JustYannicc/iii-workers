// Saving a sign-in by code (a PIN's, Amazon's) once the person approved it. The code's time no longer
// counts, and what follows the saved account cannot make it look unsaved.
import { Cause, Clock, Effect } from "effect";
import { failureKind } from "iii-effect";

import type { Progress } from "./attempts.ts";
import type { SignInFailed } from "./contracts.ts";

/** How long the result of an approved sign-in is kept at least, from the end of its save. */
const RESULT_KEPT_MS = 10 * 60_000;

/** Runs the save of an approved sign-in, which waits for it however long it takes. */
export const whileSaving = <A, E, R>(
  attempt: { readonly progress: Progress; expiresAt: number },
  save: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* saving() {
    const { expiresAt } = attempt;
    attempt.expiresAt = Number.POSITIVE_INFINITY;
    yield* attempt.progress.approved;
    return yield* save.pipe(
      Effect.ensuring(
        Effect.gen(function* saved() {
          attempt.expiresAt = Math.max(
            expiresAt,
            (yield* Clock.currentTimeMillis) + RESULT_KEPT_MS
          );
        })
      )
    );
  });

/** The account is connected already, whatever becomes of its default, a note on it or the news. */
export const savedAfterwards = <A, E, R>(
  news: Effect.Effect<A, E, R>,
  lost = "set as the default or announced"
) =>
  news.pipe(
    Effect.catchDefect((defect) =>
      Effect.logWarning(
        `a sign-in was saved, but not ${lost}: ${failureKind(Cause.fail(defect))}`
      )
    )
  );

/** A save that crashed (the state worker away) ends the sign-in as not saved, logged by its kind. */
export const crashedAsNotSaved = (notSaved: SignInFailed) =>
  Effect.catchDefect((defect) =>
    Effect.logError(
      `a sign-in crashed while it was saved: ${failureKind(Cause.fail(defect))}`
    ).pipe(Effect.andThen(Effect.fail(notSaved)))
  );
