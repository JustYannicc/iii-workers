// Saving a sign-in by code (a PIN's, Amazon's) once the person approved it. The code's time no longer
// counts, and what follows the saved account cannot make it look unsaved.
import { Clock, Effect } from "effect";

import type { Progress } from "./attempts.ts";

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

/** The account is connected already, whatever becomes of its default or the news of it. */
export const savedAfterwards = <A, E, R>(news: Effect.Effect<A, E, R>) =>
  news.pipe(
    Effect.catchDefect(() =>
      Effect.logWarning(
        "a sign-in by code was saved, but not set as the default or announced"
      )
    )
  );
