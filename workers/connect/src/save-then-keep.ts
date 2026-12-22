// A key a person's page made works only once it is saved: saved first, then kept as a client. When
// it was not kept, it is taken out of the store again, but only after its client was undone. The one
// order for every kind of such key.
import { Effect, Exit, Option, Redacted } from "effect";

import { TokenStore } from "./token-store.ts";

/** How a new key's client is kept, and undone when that may have failed halfway. */
export interface Keeping<R> {
  /** Makes the key work: whether it did. */
  readonly keep: Effect.Effect<boolean, never, R>;
  /** Makes it stop working, whether or not `keep` got that far. */
  readonly undo: Effect.Effect<unknown, never, R>;
}

/**
 * Saves `key` under `name` with connect as its only reader, then keeps its client. `name` belongs to
 * this one attempt: it holds a random part, so nothing done here touches another key's.
 *
 * - `saved`: both held.
 * - `not_saved`: the store did not take it, so there is no client.
 * - `not_kept`: no client was kept. The key was taken out of the store again, or a warning says it
 *   may still be there. A write whose answer was lost can still land after its undo: that client is
 *   listed and can be taken back, and its key was shown to nobody.
 * - `unclear`: the client may be there and could not be undone, so the key stays saved.
 */
export const saveThenKeep = <R>(
  name: string,
  key: Redacted.Redacted,
  { keep, undo }: Keeping<R>
) =>
  Effect.gen(function* saveKey() {
    const store = yield* TokenStore;
    // Only this very key: whatever else is there is not ours to delete.
    const forget = store.read(name).pipe(
      Effect.flatMap((found) =>
        Option.isSome(found) &&
        Redacted.value(found.value) === Redacted.value(key)
          ? store.remove(name)
          : Effect.void
      ),
      Effect.tapError((failure) =>
        Effect.logWarning(
          `a key that works nowhere may still be saved: ${failure.reason}`
        )
      ),
      Effect.ignore
    );
    const saved = yield* store.write(name, key, Option.none()).pipe(
      Effect.tapError((failure) =>
        // It may have been saved all the same.
        Effect.logWarning(`a new key was not saved: ${failure.reason}`).pipe(
          Effect.andThen(forget)
        )
      ),
      Effect.orElseSucceed(() => false)
    );
    if (!saved) {
      return "not_saved" as const;
    }
    const kept = yield* Effect.exit(keep);
    if (Exit.isSuccess(kept) && kept.value) {
      return "saved" as const;
    }
    if (Exit.isFailure(kept)) {
      // The record may have been written before its answer was lost.
      const undone = yield* Effect.exit(undo);
      if (Exit.isFailure(undone)) {
        yield* Effect.logWarning(
          "a new key's client could not be confirmed or undone; the key stays saved"
        );
        return "unclear" as const;
      }
    }
    yield* forget;
    return "not_kept" as const;
  }).pipe(Effect.uninterruptible, Effect.withSpan("connect.saveThenKeep"));
