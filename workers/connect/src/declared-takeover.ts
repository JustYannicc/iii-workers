// A key somebody kept on this server before its row could take one: a declaration that says so
// (takes_kept) has connect connect it, so nobody pastes it again. It goes the way of a pasted key: it
// is tried as one, connect keeps it for the account, and the copy under the declared name becomes
// connect's own, so Replace key and Remove work as for any key. Its value is read here and handed to
// the store and the service alone.
//
// Only while the service has no account, or for the account it has when the key was given once on the
// page since. Each key once: when the person removes the account, the
// key is deleted with it, and one the store did not let go of is not taken over again.
import { Clock, Effect, Option, Redacted, Schema } from "effect";

import { accountsOf, services, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { accountsFor, keptAccess } from "./declared-copies.ts";
import { copies } from "./declared-copy-records.ts";
import { claimKept } from "./declared-copy-writes.ts";
import { acceptedEntries } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { fitsValue } from "./declared-gate.ts";
import { holdsTakenOver } from "./declared-permission.ts";
import { takeOverAlone } from "./declared-takeover-alone.ts";
import { nameTaken } from "./delivery-rules.ts";
import { fingerprintOf } from "./delivery-secrets.ts";
import { pasteNew } from "./keys.ts";
import { collection } from "./records.ts";
import { keyName, TokenStore } from "./token-store.ts";

/** How long a key its service would not take is left alone: another one is tried at once. */
const TRY_AGAIN_MS = 6 * 3_600_000;

/** The keys that did not connect, by service: which one, by its fingerprint, and when. */
const refused = new Map<
  string,
  { readonly at: number; readonly key: string }
>();

/** Tells one key from another without holding it: a script often stores a line break after one. */
const keyMark = (value: Redacted.Redacted) =>
  fingerprintOf(Redacted.make(Redacted.value(value).trim()));

/**
 * The keys taken over once, by service: which one, by its fingerprint. A person who removes the
 * account does not get it back from a copy the store did not let go of.
 */
const taken = collection(
  "connect.taken-over",
  Schema.Struct({ key: Schema.String, service: Schema.String })
);

/**
 * The key kept under the declared name, when it is one of this service's: one connect did not
 * write, or one given once on the page, before the entry kept accounts. Never one that is an
 * account's key or an app's secret by its reference, which another service would lose with it.
 */
const keptKey = Effect.fnUntraced(function* keptKey(
  service: Service,
  { secret }: Handover,
  form: Parameters<typeof fitsValue>[0]
) {
  if (
    (yield* keptAccess(secret)) !== "open" ||
    (yield* nameTaken(secret)) !== undefined
  ) {
    return Option.none<Redacted.Redacted>();
  }
  const copy = Option.getOrUndefined(yield* copies.get(service.id));
  if (copy !== undefined && copy.account !== "") {
    return Option.none<Redacted.Redacted>();
  }
  const kept = yield* (yield* TokenStore).read(secret);
  if (
    Option.isNone(kept) ||
    !fitsValue(form, Redacted.value(kept.value).trim())
  ) {
    return Option.none<Redacted.Redacted>();
  }
  const known = yield* keyMark(kept.value);
  return Option.exists(yield* taken.get(service.id), ({ key }) => key === known)
    ? Option.none<Redacted.Redacted>()
    : kept;
});

/**
 * Connects the kept key as a pasted one is, for `account` in place of its own when one is named,
 * unless this very key did not connect a while ago.
 */
const connectKept = Effect.fnUntraced(function* connectKept(
  service: Service,
  value: Redacted.Redacted,
  account?: string
) {
  const key = Redacted.value(value).trim();
  const known = yield* keyMark(value);
  const at = yield* Clock.currentTimeMillis;
  const before = refused.get(service.id);
  if (before?.key === known && at - before.at < TRY_AGAIN_MS) {
    return;
  }
  yield* pasteNew(
    service,
    account === undefined
      ? { key, service: service.id }
      : { account, key, service: service.id },
    { takenOver: true }
  ).pipe(
    Effect.tapError(() =>
      Effect.sync(() => {
        refused.set(service.id, { at, key: known });
      })
    )
  );
  yield* taken.set(service.id, { key: known, service: service.id });
  refused.delete(service.id);
  yield* Effect.logInfo(`a key kept before was taken over: ${service.id}`);
});

/**
 * The account a kept key belongs to and whose copy is not connect's yet: one whose key was taken
 * over, or the one the copy follows when the key was given once on the page since.
 */
const unclaimed = Effect.fnUntraced(function* unclaimed(
  service: Service,
  handover: Handover
) {
  const copy = Option.getOrUndefined(yield* copies.get(service.id));
  if (copy === undefined) {
    return (yield* accountsOf(suiteOf(service))).find(holdsTakenOver);
  }
  return copy.account === ""
    ? (yield* accountsFor(service, handover)).at(0)
    : undefined;
});

const readKey = Effect.fnUntraced(function* readKey(record: AccountRecord) {
  const name = keyName(record.secret);
  return name === undefined
    ? Option.none<Redacted.Redacted>()
    : yield* (yield* TokenStore).read(name);
});

/** The copy becomes connect's own, while it still holds the very key the account has. */
const claim = Effect.fnUntraced(function* claim(
  service: Service,
  handover: Handover,
  record: AccountRecord
) {
  const held = yield* readKey(record);
  if (Option.isSome(held)) {
    yield* claimKept(service, handover, record, held.value);
  }
});

/** The account takes the key given once since, when that is another one than its own. */
const takeNewer = Effect.fnUntraced(function* takeNewer(
  service: Service,
  handover: Handover,
  record: AccountRecord,
  form: Parameters<typeof fitsValue>[0]
) {
  const copy = Option.getOrUndefined(yield* copies.get(service.id));
  if (
    copy?.account !== "" ||
    (yield* nameTaken(handover.secret)) !== undefined
  ) {
    return;
  }
  const kept = yield* (yield* TokenStore).read(handover.secret);
  if (
    Option.isNone(kept) ||
    !fitsValue(form, Redacted.value(kept.value).trim())
  ) {
    return;
  }
  const own = yield* readKey(record);
  const same =
    Option.isSome(own) &&
    (yield* keyMark(own.value)) === (yield* keyMark(kept.value));
  if (!same) {
    yield* connectKept(service, kept.value, record.account);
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
        if ((yield* accountsOf(suiteOf(service))).length === 0) {
          const kept = yield* keptKey(service, handover, entry.value);
          if (Option.isSome(kept)) {
            yield* connectKept(service, kept.value);
          }
        } else {
          const before = yield* unclaimed(service, handover);
          if (before !== undefined) {
            yield* takeNewer(service, handover, before, entry.value);
          }
        }
        // Read again: its key may be another one now.
        const record = yield* unclaimed(service, handover);
        if (record !== undefined) {
          yield* claim(service, handover, record);
        }
      }).pipe(
        takeOverAlone,
        Effect.catchCause((cause) =>
          Effect.logWarning(`could not take over ${id}'s kept key`, cause)
        )
      );
    }
  }
);
