// The end of a key connect kept itself from a paste: deleted from the secret store once its account
// was removed or holds another (Replace key). Only such a key is connect's to delete, and its record
// says so (`kept`, key-bindings-store.ts). A key a person keeps and linked by reference stays,
// whatever its name looks like, and so does one from before connect marked them, and one another
// worker may read. It is marked before its account lets go of it, so a connect stopped in between
// still deletes it; one that could not be deleted is tried again at every scheduled check, and can
// be connected nowhere until then.
//
// Whoever marks and ends a key holds its suite's lock (web-links.ts), as Remove, Rename, Replace
// key and the check do: no account takes or loses a key meanwhile.
import { Effect, Option } from "effect";
import { sayOnChange } from "iii-effect";

import { everyAccount, services } from "./accounts.ts";
import { bindings } from "./key-bindings-store.ts";
import type { KeyBinding } from "./key-bindings-store.ts";
import { keyName, secretRef, TokenStore } from "./token-store.ts";
import { changingLinks } from "./web-links.ts";

const connectsOwn = (binding: KeyBinding) =>
  binding.kept === true &&
  binding.purpose === undefined &&
  binding.pending !== true;

/** Says that the key an account holds goes, before the account does: whether it is connect's to delete. */
export const markLeaving = Effect.fnUntraced(function* markLeaving(
  reference: string | undefined
) {
  const name = keyName(reference);
  if (name === undefined) {
    return false;
  }
  const marked = yield* bindings.modify(name, (binding) =>
    connectsOwn(binding)
      ? Option.some({ ...binding, leaving: name })
      : Option.none()
  );
  return Option.isSome(marked);
});

/** The key stays after all: an account holds it, or somebody else may read it. */
export const unmarkLeaving = (name: string) =>
  bindings
    .modify(name, ({ leaving, ...binding }) =>
      leaving === undefined ? Option.none() : Option.some(binding)
    )
    .pipe(Effect.asVoid);

/** Deletes a marked key, unless an account holds it or another worker may read it. */
const dropMarked = Effect.fnUntraced(function* dropMarked(name: string) {
  const accounts = yield* everyAccount;
  // One that does not read could be the account that holds it.
  if (Option.isNone(accounts)) {
    return "later" as const;
  }
  const store = yield* TokenStore;
  const readers = yield* store.readersOf(name);
  const reference = secretRef(name);
  if (
    accounts.value.some(({ secret }) => secret === reference) ||
    Option.exists(readers, (others) => others.length > 0)
  ) {
    yield* unmarkLeaving(name);
    return "kept" as const;
  }
  if (Option.isSome(readers)) {
    yield* store.remove(name);
  }
  yield* bindings.takeIf(name, ({ leaving }) => leaving === name);
  yield* Effect.logInfo("a key no account holds any more was deleted");
  return "deleted" as const;
});

/** The same, never failing: what goes wrong is left to the next check. */
const dropped = (name: string) =>
  dropMarked(name).pipe(
    Effect.catchCause((cause) =>
      Effect.logDebug("a key was not deleted", cause).pipe(
        Effect.as("later" as const)
      )
    )
  );

/**
 * Ends the key an account held, once that account is gone or holds another, by what markLeaving
 * said of it. `deleted`: it is not in the store. `kept`: it is not connect's to delete. `later`:
 * the next check tries again. Never fails.
 */
export const endKey = Effect.fnUntraced(function* endKey(
  reference: string | undefined,
  marked: boolean
) {
  const name = keyName(reference);
  if (name === undefined) {
    return "kept" as const;
  }
  if (marked) {
    return yield* dropped(name);
  }
  const store = yield* TokenStore;
  // One that is not there is not kept either.
  return yield* store.readersOf(name).pipe(
    Effect.map((there) =>
      Option.isNone(there) ? ("deleted" as const) : ("kept" as const)
    ),
    Effect.catchTag("TokenStoreFailed", () => Effect.succeed("kept" as const))
  );
});

/** What connect's log says works or fails, once for each change. */
const DELETING = "deleting the keys no account holds any more";

/** At every scheduled check: the keys that could not be deleted, or whose end was cut short. */
export const sweepLeaving = Effect.gen(function* sweepLeaving() {
  let left = 0;
  for (const { leaving, service } of yield* bindings.list) {
    if (leaving !== undefined) {
      const known = yield* services.get(service);
      const ended = yield* Option.match(known, {
        onNone: () => dropped(leaving),
        onSome: (described) => changingLinks(dropped(leaving), described),
      });
      left += ended === "later" ? 1 : 0;
    }
  }
  if (left === 0) {
    yield* sayOnChange(DELETING, undefined);
    return;
  }
  yield* sayOnChange(
    DELETING,
    Option.isNone(yield* everyAccount)
      ? "an account's record does not read, and it could hold any of them"
      : "the secret store did not delete one"
  );
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("the keys to delete were not looked for", cause)
  )
);
