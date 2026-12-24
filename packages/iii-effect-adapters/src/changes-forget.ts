// Deleting what changes() keeps for a key: by hand (the poll's reset), or for every key whose
// cursor belongs to an account the person removed.
import { Effect, Option } from "effect";
import { call, saidOnce, sayOnChange } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet, stateKeys, stateTake } from "iii-effect/state";

import { readDue, readPlace } from "./changes-record.ts";
import { dueKeyOf } from "./changes-store.ts";
import { dropLock, withLock } from "./lock.ts";
import type { Kept } from "./owner.ts";

// Two deletes and a read, each a call to state of its own.
const LEASE = "1 minute";

/** The scope of the locks that keep copies from looking at one key together. */
export const lockScopeOf = (scope: string) => `${scope}-looking`;

/** Deletes records of a scope one after the other, and answers which there were. */
const takeInTurn = (scope: string, keys: readonly string[]) =>
  Effect.all(
    keys.map((key) =>
      call(stateTake, { key, scope }).pipe(
        Effect.map((was) => (was === null || was === undefined ? [] : [key]))
      )
    )
  ).pipe(Effect.map((taken) => taken.flat()));

/**
 * Deletes a key's two records and answers which there were. The due list first, then the cursor,
 * one after the other. A look between the two finds a cursor without its due list and stops
 * (record_unreadable) writing nothing; with the cursor taken first, a look between them would
 * write a fresh due list for this to take, and a cursor after it, for good.
 */
export const clearRecords = (scope: string, placeKey: string) =>
  takeInTurn(scope, [dueKeyOf(placeKey), placeKey]);

/**
 * Deletes a key's two records from inside a look, which holds the key's lock, so no other look
 * comes between. The cursor first: cut short there, the next look finds a due list without a
 * cursor and starts from now, where a cursor without its due list would stop every look until a
 * person clears it.
 */
export const clearRecordsInLook = (scope: string, placeKey: string) =>
  takeInTurn(scope, [placeKey, dueKeyOf(placeKey)]);

/**
 * Deletes a key's lock when the key has no records, as after a look at an account that is gone: the
 * key may be that account's name, which would else come back with every look.
 */
export const dropLockWithoutRecords = (scope: string, placeKey: string) =>
  call(stateGet, { key: placeKey, scope }).pipe(
    Effect.flatMap((stored) =>
      stored === null || stored === undefined
        ? dropLock(placeKey, lockScopeOf(scope))
        : Effect.void
    ),
    saidOnce(`deleting the lock of ${scope}/${placeKey}`)
  );

/**
 * What the records under `key` keep about accounts. They are found by their keys in state, not by
 * the worker's settings, so the record of a key no longer looked at is found too. `startAfresh` is
 * run for each key whose records went: a refusal it waited after was the removed account's, and
 * must not hold up another signed in under the same name.
 */
export const keptUnder = (
  scope: string,
  key: string,
  startAfresh: (at: string) => Effect.Effect<void>
): Kept<IIIWorker> => {
  const ownerAt = (placeKey: string) =>
    call(stateGet, { key: placeKey, scope }).pipe(
      Effect.tap((stored) =>
        // Nobody can say whose it is, so it stays: said, or it would stay unseen.
        sayOnChange(
          `the record ${scope}/${placeKey}`,
          stored === null ||
            stored === undefined ||
            Option.isSome(readPlace(stored)) ||
            Option.isSome(readDue(stored))
            ? undefined
            : "it cannot be read, so it is not deleted with its account"
        )
      ),
      Effect.map((stored) => Option.getOrUndefined(readPlace(stored))?.owner)
    );
  const owned = Effect.gen(function* readOwners() {
    const { keys } = yield* call(stateKeys, { scope });
    // A due list has no cursor, so it reads as nobody's and goes with the cursor beside it.
    const found = yield* Effect.forEach(
      keys.filter((each) => each === key || each.startsWith(`${key}/`)),
      (placeKey) =>
        ownerAt(placeKey).pipe(Effect.map((owner) => ({ owner, placeKey })))
    );
    return found.flatMap(({ owner, placeKey }) =>
      owner === undefined ? [] : [{ owner, placeKey }]
    );
  });

  // Under the key's own lock, reading again whose it is: a look may have started the key afresh
  // for another account meanwhile, whose cursor stays.
  const clearIfOf = (accountId: string, placeKey: string) =>
    Effect.gen(function* clearOwned() {
      const owner = yield* ownerAt(placeKey);
      if (owner?.account_id !== accountId) {
        return false;
      }
      yield* clearRecords(scope, placeKey);
      return true;
    }).pipe(
      withLock(placeKey, {
        lease: LEASE,
        scope: lockScopeOf(scope),
        timeout: "0 millis",
      }),
      // Before the lock goes: should state fail there, no later look finds a record to end it by.
      Effect.tap((cleared) =>
        cleared ? startAfresh(placeKey.slice(key.length + 1)) : Effect.void
      ),
      // The lock's key may hold the account's name.
      Effect.andThen(dropLock(placeKey, lockScopeOf(scope))),
      // A look holds the key: `owners` still names the account, and it is asked again.
      Effect.catchTag("LockTimeout", () => Effect.void)
    );

  return {
    forget: ({ account_id }) =>
      Effect.gen(function* forgetOwner() {
        for (const { owner, placeKey } of yield* owned) {
          if (owner.account_id === account_id) {
            yield* clearIfOf(account_id, placeKey);
          }
        }
      }),
    owners: owned.pipe(Effect.map((found) => found.map(({ owner }) => owner))),
  };
};
