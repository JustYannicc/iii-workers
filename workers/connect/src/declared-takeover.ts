// A key somebody kept on this server before its row could take one: a declaration that says so
// (takes_kept) has connect connect it, so nobody pastes it again. It goes the way of a pasted key: it
// is tried as one, connect keeps it for the account, and the copy under the declared name becomes
// connect's own, so Replace key and Remove work as for any key. Its value is read here and handed to
// the store and the service alone.
//
// Only while the service has no account. Once the person removes it, the key is deleted with its
// account, so there is nothing left to take over.
import { Clock, Effect, Option, Redacted } from "effect";

import { accountsOf, services, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { keptAccess, keptThere } from "./declared-copies.ts";
import { copies } from "./declared-copy-records.ts";
import { claimKept } from "./declared-copy-writes.ts";
import { acceptedEntries } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { fitsValue } from "./declared-gate.ts";
import { holdsTakenOver } from "./declared-permission.ts";
import { fingerprintOf } from "./delivery-secrets.ts";
import { pasteNew } from "./keys.ts";
import { keyName, TokenStore } from "./token-store.ts";

/** How long a key its service would not take is left alone: another one is tried at once. */
const TRY_AGAIN_MS = 6 * 3_600_000;

/** The keys that did not connect, by service: which one, by its fingerprint, and when. */
const refused = new Map<
  string,
  { readonly at: number; readonly key: string }
>();

/** The key kept under the declared name, when it is one of this service's and not connect's own. */
const keptKey = Effect.fnUntraced(function* keptKey(
  service: Service,
  { secret }: Handover,
  fits: (value: string) => boolean
) {
  if (
    (yield* keptAccess(secret)) !== "open" ||
    (yield* keptThere(service.id, secret, fits)) !== "fits"
  ) {
    return Option.none<Redacted.Redacted>();
  }
  return yield* (yield* TokenStore).read(secret);
});

/** Connects the kept key as a pasted one is, unless this very key did not connect a while ago. */
const connectKept = Effect.fnUntraced(function* connectKept(
  service: Service,
  value: Redacted.Redacted
) {
  // A script often stores a line break after a key.
  const key = Redacted.value(value).trim();
  const known = yield* fingerprintOf(value);
  const at = yield* Clock.currentTimeMillis;
  const before = refused.get(service.id);
  if (before?.key === known && at - before.at < TRY_AGAIN_MS) {
    return;
  }
  yield* pasteNew(
    service,
    { key, service: service.id },
    { takenOver: true }
  ).pipe(
    Effect.tapError(() =>
      Effect.sync(() => {
        refused.set(service.id, { at, key: known });
      })
    )
  );
  refused.delete(service.id);
  yield* Effect.logInfo(`a key kept before was taken over: ${service.id}`);
});

/** An account whose key was taken over and whose copy is not connect's yet. */
const unclaimed = Effect.fnUntraced(function* unclaimed(
  service: Service,
  records: readonly AccountRecord[]
) {
  const record = records.find(holdsTakenOver);
  return record !== undefined && Option.isNone(yield* copies.get(service.id))
    ? record
    : undefined;
});

/** The copy becomes connect's own, while it still holds the very key the account has. */
const claim = Effect.fnUntraced(function* claim(
  service: Service,
  handover: Handover,
  record: AccountRecord
) {
  const name = keyName(record.secret);
  const held =
    name === undefined
      ? Option.none<Redacted.Redacted>()
      : yield* (yield* TokenStore).read(name);
  if (Option.isSome(held)) {
    yield* claimKept(service, handover, record, held.value);
  }
});

/** Takes over the keys kept before for every declaration that says so, one that fails apart from the others. */
export const takeOverKept = Effect.fn("connect.takeOverKept")(
  function* takeOverKept() {
    const known = yield* services.list;
    for (const { entry, handover, id } of yield* acceptedEntries()) {
      const service = known.find((each) => each.id === id);
      if (
        entry.takes_kept !== true ||
        handover === undefined ||
        service === undefined
      ) {
        continue;
      }
      yield* Effect.gen(function* takeOver() {
        const suite = suiteOf(service);
        if ((yield* accountsOf(suite)).length === 0) {
          const kept = yield* keptKey(service, handover, (value) =>
            fitsValue(entry.value, value)
          );
          if (Option.isSome(kept)) {
            yield* connectKept(service, kept.value);
          }
        }
        const record = yield* unclaimed(service, yield* accountsOf(suite));
        if (record !== undefined) {
          yield* claim(service, handover, record);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(`could not take over ${id}'s kept key`, cause)
        )
      );
    }
  }
);
