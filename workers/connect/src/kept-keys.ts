// The end of a key connect kept itself from a paste: deleted from the secret store once its account
// was removed or holds another (Replace key). Only such a key is connect's to delete, and its record
// says so (`kept`, key-bindings-store.ts). A key a person keeps and linked by reference stays,
// whatever its name looks like, and so does one from before connect marked them. A delete that
// fails is tried again at every scheduled check; until then the key can be connected nowhere.
import { Effect, Option } from "effect";

import { accountsOf } from "./accounts.ts";
import { bindings } from "./key-bindings-store.ts";
import { keyName, secretRef, TokenStore } from "./token-store.ts";

/** What became of the key: `kept` is not connect's to delete, or an account holds it. */
type Ended = "deleted" | "kept" | "later";

/** Says that a key goes, before its account does, so a connect stopped in between still deletes it. */
export const markLeaving = Effect.fnUntraced(function* markLeaving(
  reference: string | undefined
) {
  const name = keyName(reference);
  if (name === undefined) {
    return false;
  }
  const marked = yield* bindings.modify(name, (binding) =>
    binding.kept === true &&
    binding.purpose === undefined &&
    binding.pending !== true
      ? Option.some({ ...binding, leaving: name })
      : Option.none()
  );
  return Option.isSome(marked);
});

/** Deletes one key marked so. One an account holds stays, and its mark goes: its removal failed. */
const dropLeaving = Effect.fnUntraced(function* dropLeaving(name: string) {
  const reference = secretRef(name);
  if ((yield* accountsOf()).some(({ secret }) => secret === reference)) {
    yield* bindings.modify(name, ({ leaving: _marked, ...binding }) =>
      Option.some(binding)
    );
    return "kept" as const;
  }
  const store = yield* TokenStore;
  yield* store.remove(name).pipe(
    Effect.catchTag("TokenStoreFailed", (failure) =>
      // Gone already is as good as deleted.
      store
        .readersOf(name)
        .pipe(
          Effect.flatMap((there) =>
            Option.isNone(there) ? Effect.void : Effect.fail(failure)
          )
        )
    )
  );
  yield* bindings.takeIf(name, ({ leaving }) => leaving === name);
  yield* Effect.logInfo("a key no account holds any more was deleted");
  return "deleted" as const;
});

const droppedOrLater = (name: string) =>
  dropLeaving(name).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "a key no account holds any more was not deleted yet; the next check does",
        cause
      ).pipe(Effect.as("later" as const))
    )
  );

/** Deletes the key an account held, once that account is gone or holds another. */
export const endKey = Effect.fnUntraced(function* endKey(
  reference: string | undefined
) {
  const name = keyName(reference);
  const ended: Ended =
    name !== undefined && (yield* markLeaving(reference))
      ? yield* droppedOrLater(name)
      : "kept";
  return ended;
});

/** At every scheduled check: the keys whose delete failed, or was cut short. */
export const sweepLeaving = Effect.gen(function* sweepLeaving() {
  for (const { leaving } of yield* bindings.list) {
    if (leaving !== undefined) {
      yield* droppedOrLater(leaving);
    }
  }
});
