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
import { defaultCopies } from "./declared-active.ts";
import {
  allowCovers,
  copies,
  leftOf,
  nameFor,
  sameName,
  sameReaders,
} from "./declared-copy-records.ts";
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
import { keep, letGo } from "./declared-leftovers.ts";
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
  for (const left of leftOf(copy)) {
    if (Option.isSome(yield* holdsOurs(left))) {
      yield* (yield* TokenStore).remove(left.secret);
    }
  }
  yield* copies.remove(copy.key);
  yield* Effect.logInfo(`declared copy taken back: ${copy.service}`);
});

/**
 * A person's allow stays on its copy's record when connect writes the copy again: it covers the
 * copy only under the name and reader it was given for (allowCovers), so a move ends it there.
 */
const withAllow = (written: Copy, before: Option.Option<Copy>): Copy => {
  const allowed = Option.getOrUndefined(before)?.allowed;
  return allowed === undefined ? written : { ...written, allowed };
};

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
  const key = deliveryKey(service.id, account, perAccountCopy(handover));
  const before = yield* copies.get(key);
  const declaredName = nameFor(handover, account);
  // A name that differs only in case is the same name: kept as connect wrote it, never moved.
  const secret =
    Option.isSome(before) && sameName(before.value.secret, declaredName)
      ? before.value.secret
      : declaredName;
  if ((yield* nameTaken(secret)) !== undefined) {
    return "name_taken";
  }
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
    before.value.account === account &&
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
  const written: Copy = {
    account,
    at: yield* now,
    key,
    readers: [...handover.readers],
    secret,
    service: service.id,
    written: next,
  };
  yield* keep(withAllow(written, before), before, moved && Option.isSome(old));
  yield* Effect.logInfo(`declared copy written: ${service.id}`);
  return "written";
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
 * Whether an account's credential may become this declared copy: one whose sign-in or key began on
 * connect's page in the console (`begun_on_page`), or, for this one copy alone, one a person
 * allowed on the Allow page as it is now (allowCovers). No start from anywhere else ever ends in a
 * copy, whatever let it begin. An account from before the mark needs one sign-in on the page.
 */
export const mayCopy = Effect.fn("connect.declared.mayCopy")(function* mayCopy(
  service: Service,
  handover: Handover,
  record: AccountRecord
) {
  if (record.begun_on_page === true) {
    return true;
  }
  const key = deliveryKey(service.id, record.account, perAccountCopy(handover));
  const copy = Option.getOrUndefined(yield* copies.get(key));
  return allowCovers(
    copy?.allowed,
    record,
    nameFor(handover, record.account),
    handover.readers
  );
});

/**
 * Ends a person's allow that no longer covers its copy (another name, another reader, another
 * account or credential): from then on only the page's mark writes it.
 */
const endAllow = Effect.fn("connect.declared.endAllow")(function* endAllow(
  service: Service,
  handover: Handover,
  record: AccountRecord
) {
  const key = deliveryKey(service.id, record.account, perAccountCopy(handover));
  const copy = yield* copies.get(key);
  if (Option.isNone(copy) || copy.value.allowed === undefined) {
    return;
  }
  const { allowed: _allowed, ...rest } = copy.value;
  yield* copies.set(key, rest);
  yield* Effect.logInfo(
    `a person's allow no longer covers ${service.id}'s copy`
  );
});

/**
 * Takes back a copy its account may not write anew, or not now, that is not where its accepted
 * entry puts it: under another name, or readable by a reader the entry no longer names. Only what connect wrote
 * is deleted (takeBack); the row already asks for a sign-in on the page, which writes it where
 * the entry says. A copy still where the entry puts it stays, not renewed.
 */
const takeBackMisplaced = Effect.fn("connect.declared.takeBackMisplaced")(
  function* takeBackMisplaced(
    service: Service,
    handover: Handover,
    record: AccountRecord
  ) {
    const key = deliveryKey(
      service.id,
      record.account,
      perAccountCopy(handover)
    );
    const copy = yield* copies.get(key);
    if (Option.isNone(copy)) {
      return;
    }
    const elsewhere = !sameName(
      copy.value.secret,
      nameFor(handover, record.account)
    );
    const readByOthers = copy.value.readers.some(
      (reader) => !handover.readers.includes(reader)
    );
    if (elsewhere || readByOthers) {
      yield* takeBack(copy.value);
    }
  }
);

/**
 * Keep one connected account's copy current: its credential as it is now, renewed ahead. An
 * account waiting for a person keeps what it had until it is signed in again, unless its entry
 * moved the copy or dropped a reader, and one whose credential may not become the copy writes
 * nothing.
 */
const keepCurrent = Effect.fn("connect.declared.keepCurrent")(
  function* keepCurrent(
    service: Service,
    handover: Handover,
    record: AccountRecord
  ) {
    if (!(yield* mayCopy(service, handover, record))) {
      yield* endAllow(service, handover, record);
      yield* takeBackMisplaced(service, handover, record);
      return;
    }
    // Waiting for a person, it cannot write the copy where the entry now puts it: one left under
    // another name, or readable by a reader the entry dropped, goes now, not at its sign-in.
    if (record.status !== "connected") {
      yield* takeBackMisplaced(service, handover, record);
      return;
    }
    const token = yield* freshToken(service, record);
    return yield* put(service, handover, record.account, token, false);
  }
);

/** A default change concerns only the copies of that suite that follow its default. */
export const moveDefaultCopies = Effect.fn(
  "connect.declared.moveDefaultCopies"
)(function* moveDefaultCopies(suite: string) {
  for (const { service, handover } of yield* defaultCopies(suite)) {
    for (const record of yield* accountsFor(service, handover)) {
      yield* keepCurrent(service, handover, record).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            `could not switch ${service.id}'s declared copy`,
            cause
          )
        )
      );
    }
  }
});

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
    for (const { entry, handover, id } of entries) {
      yield* deliveriesFor(entry.description, handover).pipe(
        Effect.flatMap((found) =>
          "handed" in found && handover !== undefined
            ? takeOverDeliveries(id, handover, found.handed, found.done)
            : Effect.void
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning(`could not hand ${id}'s deliveries over`, cause)
        )
      );
    }
    const known = yield* services.list;
    // What each kept copy should be: its name and its readers, by its key.
    const wanted = new Map<string, Wanted>();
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
        const result = yield* keepCurrent(service, handover, record).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `could not keep ${id}'s declared copy`,
              cause
            ).pipe(Effect.as("failed" as const))
          )
        );
        wanted.set(deliveryKey(id, record.account, perAccountCopy(handover)), {
          ...handover,
          name: nameFor(handover, record.account),
          retry:
            result !== undefined && result !== "same" && result !== "written",
        });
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
      } else if (readable && leftOf(copy).length > 0) {
        // Copies left under names it moved from: tried again at every check while the file reads.
        yield* letGo(copy);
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

interface Wanted extends Handover {
  readonly name: string;
  readonly retry?: boolean;
}

/**
 * Whether a copy connect wrote goes: its account is gone, or a file that read cleanly no longer
 * names its entry, or its accepted entry no longer keeps a copy for that account. A copy of an
 * entry refused, or of anything while the file did not read, stays: a broken file never takes a
 * live credential away. A copy whose name or readers changed is replaced by put, never here.
 */
const mayTakeBack = Effect.fn("connect.declared.mayTakeBack")(
  function* mayTakeBack(
    copy: Copy,
    wanted: ReadonlyMap<string, Wanted>,
    accepted: ReadonlySet<string>,
    readable: boolean
  ) {
    // While the file does not read, nothing goes, a removed account's copy included: it goes at
    // the first check after a file reads.
    if (!readable) {
      return false;
    }
    if (yield* accountGone(copy)) {
      // A failed switch still needs the old value for the next compare-and-set.
      const target = wanted.get(copy.key);
      return (
        target?.retry !== true ||
        target.account !== undefined ||
        perAccountCopy(target) ||
        !sameName(target.name, copy.secret) ||
        !sameReaders(target.readers, copy.readers)
      );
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
      sameName(copy.value.secret, secret) &&
      Option.isSome(yield* holdsOurs(copy.value))
    ) {
      return false;
    }
    return Option.isSome(yield* (yield* TokenStore).read(secret));
  }
);

/**
 * What a copy's one name holds, as connect may see it: a secret the store keeps for other workers
 * only (forbidden: its SECRET_FORBIDDEN, whoever wrote it, connect's own copy written over
 * included, since connect always keeps itself a reader of what it writes); one the store could
 * not say anything of (unknown: a timeout, a backend away); or anything else (open). Connect never
 * writes or deletes a forbidden one.
 */
export const keptAccess = Effect.fn("connect.declared.keptAccess")(
  function* keptAccess(secret: string) {
    return yield* (yield* TokenStore).access(secret).pipe(
      Effect.map((access) =>
        access === "forbidden" ? ("forbidden" as const) : ("open" as const)
      ),
      Effect.catchTag("TokenStoreFailed", () =>
        Effect.succeed("unknown" as const)
      )
    );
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
    if (!(yield* mayCopy(service, handover, record))) {
      return "not_begun_on_page";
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
