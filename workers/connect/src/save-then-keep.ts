// A key a person's page made works only once it is saved: saved first, then kept as a client, and
// taken out of the store again when it was not kept. The one order for every kind of such key.
import { Effect, Option } from "effect";
import type { Redacted } from "effect";

import { TokenStore } from "./token-store.ts";

/**
 * Saves `key` under `name` with connect as its only reader, then runs `keep`, which makes it work
 * and says whether it did. `saved` when both held; `taken` when something else is saved under the
 * name, which is never written over; `not_saved` when the store did not take it; `not_kept` when
 * `keep` did not. In the last two nothing of the key is left.
 */
export const saveThenKeep = Effect.fn("connect.saveThenKeep")(
  function* saveThenKeep<R>(
    name: string,
    key: Redacted.Redacted,
    keep: Effect.Effect<boolean, never, R>
  ) {
    const store = yield* TokenStore;
    const forget = store.remove(name).pipe(
      Effect.tapError((failure) =>
        Effect.logWarning(
          `a key that works nowhere stays saved: ${failure.reason}`
        )
      ),
      Effect.ignore
    );
    const saved = yield* store.write(name, key, Option.none()).pipe(
      // A write that failed may have been made all the same.
      Effect.tapError((failure) =>
        Effect.logWarning(`a new key was not saved: ${failure.reason}`).pipe(
          Effect.andThen(forget)
        )
      ),
      Effect.option
    );
    if (Option.isNone(saved)) {
      return "not_saved" as const;
    }
    if (!saved.value) {
      return "taken" as const;
    }
    const kept = yield* keep.pipe(Effect.onError(() => forget));
    if (!kept) {
      yield* forget;
      return "not_kept" as const;
    }
    return "saved" as const;
  }
);
