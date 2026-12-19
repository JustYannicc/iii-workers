// The copy of a declared service's credential, kept where its declaration says (store_as, or its
// description's deliver), on the same terms as a delivery a person allowed (deliver.ts): written
// with connect and exactly the declared readers able to read it, kept current (renewed ahead of
// time, from freshToken), written only over what connect wrote there last (a fingerprint, as a
// delivery's), and deleted when the entry, its readers or the account go. The declaration is the
// allow: there is no question for a person.
//
// A secret already kept under the declared name that connect did not write is left as it is: the
// page says a key for this is already kept on this server, and only a key the person pastes after
// confirming that replaces it. A one_time key keeps no account: the copy is all there is.
import type { Redacted } from "effect";
import { Effect, Option } from "effect";

import { accountFor, accountsOf, now, services, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { copies, nameFor, sameReaders } from "./declared-copy-records.ts";
import type { Copy } from "./declared-copy-records.ts";
import { deliveriesFor, takeOverDeliveries } from "./declared-deliveries.ts";
import {
  acceptedEntries,
  acceptedFor,
  fileReadable,
  inFile,
  perAccountCopy,
} from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { freshToken } from "./deliver.ts";
import { deliveryKey, nameTaken } from "./delivery-rules.ts";
import { fingerprintOf, holdsOurs } from "./delivery-secrets.ts";
import { accountOf, secretRef, TokenStore } from "./token-store.ts";

/** Delete the copy connect wrote, if it still holds what connect wrote, and forget it. */
const takeBack = Effect.fn("connect.declared.takeBack")(function* takeBack(
  copy: Copy
) {
  if (Option.isSome(yield* holdsOurs(copy))) {
    yield* (yield* TokenStore).remove(copy.secret);
  }
  if (copy.left !== undefined && Option.isSome(yield* holdsOurs(copy.left))) {
    yield* (yield* TokenStore).remove(copy.left.secret);
  }
  yield* copies.remove(copy.key);
  yield* Effect.logInfo(`declared copy taken back: ${copy.service}`);
});

/**
 * Write `value` as the copy for `key`: over what connect wrote there last (its fingerprint
 * record), and over a secret someone else keeps there, the same value or not, only when `replace`
 * (a person confirmed it for this name). A copy the declaration moved to another name is let go of
 * only once the new one is written and read back.
 */
const put = Effect.fn("connect.declared.put")(function* put(
  service: Service,
  handover: Handover,
  account: string,
  value: Redacted.Redacted,
  replace: boolean
) {
  const secret = nameFor(handover, account);
  const key = deliveryKey(service.id, account, perAccountCopy(handover));
  if ((yield* nameTaken(secret)) !== undefined) {
    return "name_taken";
  }
  const before = yield* copies.get(key);
  // A copy the declaration moved to another name keeps its old one until the new one is written
  // and read back; one whose readers changed is written again where it is.
  const moved = Option.isSome(before) && before.value.secret !== secret;
  const old = Option.isSome(before)
    ? yield* holdsOurs(before.value)
    : Option.none<Redacted.Redacted>();
  const ours = moved ? Option.none<Redacted.Redacted>() : old;
  const next = yield* fingerprintOf(value);
  if (
    Option.isSome(before) &&
    !moved &&
    sameReaders(before.value.readers, handover.readers) &&
    Option.isSome(ours) &&
    before.value.written === next
  ) {
    return "same";
  }
  const store = yield* TokenStore;
  let expected = ours;
  if (Option.isNone(ours)) {
    const kept = yield* store.read(secret);
    // Someone else's, whatever it holds: only connect's own record of what it wrote makes a
    // secret connect's. Without the person's replace it is neither written, given other readers,
    // recorded as connect's, nor ever deleted.
    if (Option.isSome(kept) && !replace) {
      return "kept_elsewhere";
    }
    expected = kept;
  }
  if (!(yield* store.write(secret, value, expected, handover.readers))) {
    return "kept_elsewhere";
  }
  // Read back before anything is let go of: a write the store did not keep changes nothing.
  const back = yield* store.read(secret);
  if (Option.isNone(back) || (yield* fingerprintOf(back.value)) !== next) {
    return "unconfirmed";
  }
  const record: Copy = {
    account,
    at: yield* now,
    key,
    readers: [...handover.readers],
    secret,
    service: service.id,
    written: next,
  };
  yield* keep(record, before, moved && Option.isSome(old));
  yield* Effect.logInfo(`declared copy written: ${service.id}`);
  return "written";
});

/**
 * Records a copy just written and read back. The copy under its old name, when the declaration
 * moved it and connect wrote it, is remembered until it is gone, and let go of only now.
 */
const keep = Effect.fn("connect.declared.keep")(function* keep(
  record: Copy,
  before: Option.Option<Copy>,
  movedOurs: boolean
) {
  const leaving =
    movedOurs && Option.isSome(before)
      ? { secret: before.value.secret, written: before.value.written }
      : Option.getOrUndefined(before)?.left;
  yield* copies.set(
    record.key,
    leaving === undefined ? record : { ...record, left: leaving }
  );
  if (leaving !== undefined) {
    yield* letGo(record, leaving);
  }
});

/**
 * Deletes a copy left under a name the declaration moved away from, while it holds what connect
 * wrote there, and forgets it once that is done; a delete that fails keeps it remembered, to be
 * tried again at the next check. One someone else has written over since is forgotten, not deleted.
 */
const letGo = Effect.fn("connect.declared.letGo")(function* letGo(
  record: Copy,
  leaving: { readonly secret: string; readonly written: string }
) {
  const ours = yield* holdsOurs(leaving).pipe(
    Effect.catchTag("TokenStoreFailed", () =>
      Effect.succeed(Option.none<Redacted.Redacted>())
    )
  );
  const gone = Option.isNone(ours)
    ? true
    : yield* (yield* TokenStore).remove(leaving.secret).pipe(
        Effect.as(true),
        Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false))
      );
  if (gone) {
    const { left: _left, ...rest } = record;
    yield* copies.set(record.key, rest);
  } else {
    yield* Effect.logWarning(
      `a moved declared copy of ${record.service} is not deleted yet`
    );
  }
});

/** The accounts a declared service's copy is for: every account of its suite, or the one named. */
export const accountsFor = Effect.fn("connect.declared.accountsFor")(
  function* accountsForCopy(service: Service, handover: Handover) {
    const suite = suiteOf(service);
    const all = yield* accountsOf(suite);
    if (perAccountCopy(handover)) {
      return all;
    }
    const whose = yield* accountFor(suite, handover.account);
    return all.filter((record) => record.account === whose);
  }
);

/**
 * Keep one connected account's copy current: its credential as it is now, renewed ahead. An
 * account waiting for a person keeps what it had until it is signed in again.
 */
const keepCurrent = (
  service: Service,
  handover: Handover,
  record: AccountRecord
) =>
  record.status === "connected"
    ? freshToken(service, record).pipe(
        Effect.flatMap((token) =>
          put(service, handover, record.account, token, false)
        ),
        Effect.asVoid
      )
    : Effect.void;

/**
 * Keep every declared copy current, or take it back: one whose entry or description is gone,
 * whose name or readers the declaration changed, or whose account was removed. Runs with
 * connect's scheduled check, at start, and after a key is pasted or an account removed.
 */
export const syncDeclared = Effect.fn("connect.syncDeclared")(
  function* syncDeclared() {
    const entries = yield* acceptedEntries();
    // A delivery of a declared id that is already its copy changes hands; any other is left as
    // it is, never deleted, and refuses the entry at the next start.
    for (const { handover, id } of entries) {
      yield* deliveriesFor(id, handover).pipe(
        Effect.flatMap((found) =>
          "handed" in found && handover !== undefined
            ? takeOverDeliveries(id, handover, found.handed)
            : Effect.void
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning(`could not hand ${id}'s deliveries over`, cause)
        )
      );
    }
    const known = yield* services.list;
    // What each kept copy should be: its name and its readers, by its key.
    const wanted = new Map<string, Handover & { readonly name: string }>();
    for (const { entry, handover, id } of entries) {
      const service = known.find((each) => each.id === id);
      if (handover === undefined || service === undefined) {
        continue;
      }
      if (entry.kind === "one_time") {
        wanted.set(id, { ...handover, name: handover.secret });
        continue;
      }
      const records = yield* accountsFor(service, handover);
      for (const record of records) {
        wanted.set(deliveryKey(id, record.account, perAccountCopy(handover)), {
          ...handover,
          name: nameFor(handover, record.account),
        });
        yield* keepCurrent(service, handover, record).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`could not keep ${id}'s declared copy`, cause)
          )
        );
      }
    }
    const readable = yield* fileReadable();
    const accepted = new Set(entries.map(({ id }) => id));
    for (const copy of yield* copies.list) {
      if (yield* mayTakeBack(copy, wanted, accepted, readable)) {
        yield* takeBack(copy).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `could not take back ${copy.service}'s declared copy`,
              cause
            )
          )
        );
      } else if (copy.left !== undefined) {
        // A copy left under the name it moved from: tried again at every check.
        yield* letGo(copy, copy.left);
      }
    }
  }
);

/** Whether the account a copy is for is gone: connect keeps no account of that name any more. */
const accountGone = Effect.fn("connect.declared.accountGone")(
  function* accountGone(copy: Copy) {
    if (copy.account === "") {
      return false;
    }
    const service = yield* services.get(copy.service);
    if (Option.isNone(service)) {
      return false;
    }
    return !(yield* accountsOf(suiteOf(service.value))).some(
      (record) => record.account === copy.account
    );
  }
);

/**
 * Whether a copy connect wrote goes: its account is gone, or a file that read cleanly no longer
 * names its entry, or its accepted entry no longer keeps a copy for that account. A copy of an
 * entry refused, or of anything while the file did not read, stays: a broken file never takes a
 * live credential away. A copy whose name or readers changed is replaced by put, never here.
 */
const mayTakeBack = Effect.fn("connect.declared.mayTakeBack")(
  function* mayTakeBack(
    copy: Copy,
    wanted: ReadonlyMap<string, unknown>,
    accepted: ReadonlySet<string>,
    readable: boolean
  ) {
    // While the file does not read, nothing goes, a removed account's copy included: it goes at
    // the first check after a file reads.
    if (!readable) {
      return false;
    }
    if (yield* accountGone(copy)) {
      return true;
    }
    if (!(yield* inFile(copy.service))) {
      return true;
    }
    return accepted.has(copy.service) && !wanted.has(copy.key);
  }
);

/** Whether a secret connect did not write is kept under this copy's name now. */
export const keptElsewhere = Effect.fn("connect.declared.keptElsewhere")(
  function* keptElsewhere(key: string, secret: string) {
    const copy = yield* copies.get(key);
    if (
      Option.isSome(copy) &&
      copy.value.secret === secret &&
      Option.isSome(yield* holdsOurs(copy.value))
    ) {
      return false;
    }
    return Option.isSome(yield* (yield* TokenStore).read(secret));
  }
);

/**
 * After a pasted key or a sign-in connected `record`: its copy, over a secret kept elsewhere only
 * when the person confirmed it for this very paste or sign-in.
 */
export const copyPasted = Effect.fn("connect.declared.copyPasted")(
  function* copyPasted(
    service: Service,
    record: AccountRecord,
    replace: boolean
  ) {
    const declared = yield* acceptedFor(service.id);
    const handover = declared?.handover;
    // Only an account the copy is for: every account of the suite, or the one it names.
    const forIt =
      handover !== undefined &&
      (yield* accountsFor(service, handover)).some(
        (each) => each.account === record.account
      );
    if (handover === undefined || !forIt) {
      return "same";
    }
    const token = yield* freshToken(service, record);
    return yield* put(service, handover, record.account, token, replace);
  }
);

/** A one_time key, kept only as its copy: no account, no check, no identity. */
export const giveOnce = Effect.fn("connect.declared.giveOnce")(
  function* giveOnce(
    service: Service,
    handover: Handover,
    key: Redacted.Redacted,
    replace: boolean
  ) {
    const result = yield* put(service, handover, "", key, replace);
    const copy = yield* copies.get(service.id);
    return { at: copy.pipe(Option.map(({ at }) => at)), result };
  }
);

/** When a one_time key's copy was given, while it still holds what connect wrote. */
export const givenAt = Effect.fn("connect.declared.givenAt")(function* givenAt(
  service: string
) {
  const copy = yield* copies.get(service);
  if (Option.isNone(copy)) {
    return Option.none<string>();
  }
  const ours = yield* holdsOurs(copy.value).pipe(
    Effect.catchTag("TokenStoreFailed", () =>
      Effect.succeed(Option.none<Redacted.Redacted>())
    )
  );
  return Option.isSome(ours)
    ? Option.some(copy.value.at)
    : Option.none<string>();
});

/**
 * A change in the token store (never its value): when it is a declared suite's sign-in, or the key
 * one of its accounts holds, its copies are made current now rather than at the next check.
 */
export const declaredChanged = Effect.fn("connect.declaredChanged")(
  function* declaredChanged(name: string) {
    const entries = yield* acceptedEntries();
    if (entries.every(({ handover }) => handover === undefined)) {
      return;
    }
    const known = yield* services.list;
    const suites = new Set(
      entries.flatMap(({ id }) => {
        const service = known.find((each) => each.id === id);
        return service === undefined ? [] : [suiteOf(service)];
      })
    );
    const signIn = accountOf(name);
    const concerns =
      signIn === undefined
        ? (yield* accountsOf()).some(
            (record) =>
              suites.has(record.service) && record.secret === secretRef(name)
          )
        : suites.has(signIn.service);
    if (concerns) {
      yield* syncDeclared();
    }
  }
);
