// The copy of a declared service's credential, kept where its declaration says (store_as, or its
// description's deliver), on the same terms as a delivery a person allowed (deliver.ts): written
// with connect and exactly the declared readers able to read it, kept current (renewed ahead of
// time, from freshToken), written only over what connect wrote there last (a fingerprint, as a
// delivery's), and deleted when the entry, its readers or the account go. The declaration is the
// allow: there is no question for a person, except for a copy declared with deliver_on_allow,
// written only while the person's allow for that account stands.
//
// A secret already kept under the declared name that connect did not write is left as it is: the
// page says a key for this is already kept on this server, and only a key the person pastes after
// confirming that replaces it. A one_time key keeps no account: the copy is all there is.
import { Effect, Option, Redacted } from "effect";

import {
  followedAccount,
  accountsOf,
  onOf,
  services,
  settleDefault,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { usesTools } from "./agents-way.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { defaultCopies, otherOwnCopies } from "./declared-active.ts";
import {
  copies,
  grantOf,
  isFor,
  leftOf,
  sameName,
} from "./declared-copy-records.ts";
import type { Copy, Reviewed } from "./declared-copy-records.ts";
import {
  givenBack,
  holdsCopy,
  oneChange,
  put,
  sameReview,
  settled,
  takeBack,
} from "./declared-copy-writes.ts";
import { deliveriesFor, takeOverDeliveries } from "./declared-deliveries.ts";
import {
  acceptedEntries,
  acceptedFor,
  fileReadable,
  inFile,
  perAccountCopy,
} from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { letGo } from "./declared-leftovers.ts";
import { matchesReview, permissionFor } from "./declared-permission.ts";
import type { Permission } from "./declared-permission.ts";
import { forgetPlaces, nameFor } from "./declared-places.ts";
import { InUse, useKey } from "./declared-use.ts";
import { freshToken } from "./deliver.ts";
import { deliveryKey } from "./delivery-rules.ts";
import { holdsOurs } from "./delivery-secrets.ts";
import { rereadPages } from "./pages-reread.ts";
import { atSite } from "./sites.ts";
import { accountOf, secretRef, TokenStore } from "./token-store.ts";

/** The accounts a declared service's copy is for: every account of its suite, or the one named. */
export const accountsFor = Effect.fn("connect.declared.accountsFor")(
  function* accountsForCopy(service: Service, handover: Handover) {
    const suite = suiteOf(service);
    const all = yield* accountsOf(suite);
    if (perAccountCopy(handover)) {
      return all;
    }
    const whose = yield* followedAccount(suite, handover.account);
    return all.filter((record) => record.account === whose);
  }
);

/**
 * Stores a default for a suite whose copies follow one but which has none: the account a copy is
 * already for, so that nothing moves, else the oldest.
 */
const settleFollowed = Effect.fn("connect.declared.settleFollowed")(
  function* settleFollowed(suite: string) {
    const followed = yield* defaultCopies(suite);
    if (followed.length === 0) {
      return;
    }
    const records = yield* accountsOf(suite);
    let holder: string | undefined;
    for (const { service } of followed) {
      const copy = Option.getOrUndefined(yield* copies.get(service.id));
      holder ??=
        copy === undefined
          ? undefined
          : records.find((record) => isFor(copy, record))?.account;
    }
    yield* settleDefault(suite, holder);
  }
);

/** The account as it is now, while a copy of this service is still for it: never another's name. */
const stillFor = Effect.fnUntraced(function* stillFor(
  service: Service,
  handover: Handover,
  record: AccountRecord
) {
  return (yield* accountsFor(service, handover)).find(
    (each) =>
      each.account === record.account &&
      (record.account_id === undefined || each.account_id === record.account_id)
  );
});

/** No review covers this account now. A previous delivery cannot stand in for a review. */
const dropUnallowed = Effect.fn("connect.declared.dropUnallowed")(
  function* dropUnallowed(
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
    if (Option.isSome(copy)) {
      yield* takeBack(copy.value);
    }
  }
);

/** Writes a reviewed copy while its account is still the one the person allowed. */
const putReviewed = Effect.fn("connect.declared.putReviewed")(
  function* putReviewed(
    service: Service,
    handover: Handover,
    current: AccountRecord,
    review: Reviewed,
    token: Redacted.Redacted,
    /** Whether the person is allowing it now; else its copy must still carry the review. */
    allowing: boolean
  ) {
    const copy = Option.getOrUndefined(
      yield* copies.get(
        deliveryKey(service.id, current.account, perAccountCopy(handover))
      )
    );
    const reviewed =
      copy !== undefined && sameReview(copy, current.account, review);
    if (
      (!allowing && !reviewed) ||
      current.account_id !== review.account_id ||
      current.identity.id !== review.identity ||
      current.status !== "connected" ||
      current.begun_on_page !== true
    ) {
      return "changed";
    }
    // Fetching the token can renew it. The answer must still cover the permissions now granted.
    if (!(yield* matchesReview(service, current, review.scopes, token))) {
      if (reviewed) {
        yield* takeBack(copy);
      }
      return "changed";
    }
    return yield* put(service, handover, current, token, undefined, review);
  }
);

/** How often a credential is fetched again because its account was renewed meanwhile. */
const MAX_FETCHES = 3;

/**
 * Fetches an account's credential and writes it with `write` while it is still the one the
 * account holds. Renewal can wait while the person changes the default or signs in again, and
 * whoever changed it writes the copy (`superseded`). Fetching may itself renew it; one that
 * something else renewed or rotated since is fetched again, so an older one never goes over a
 * newer one.
 */
const writeFresh = Effect.fn("connect.declared.writeFresh")(
  function* writeFresh<A, E, R>(
    service: Service,
    handover: Handover,
    listed: AccountRecord,
    write: (
      current: AccountRecord,
      token: Redacted.Redacted
    ) => Effect.Effect<A, E, R>
  ) {
    for (let fetched = 0; fetched < MAX_FETCHES; fetched += 1) {
      const token = yield* freshToken(service, listed);
      const result = yield* oneChange(
        Effect.gen(function* writeCurrent() {
          const current = yield* stillFor(service, handover, listed);
          if (
            current === undefined ||
            grantOf(current) !== grantOf(listed) ||
            (yield* usesTools(current))
          ) {
            return "superseded" as const;
          }
          if (
            !(yield* (yield* Credentials).holds(
              atSite(service, current.site),
              current,
              token
            ))
          ) {
            return "renewed" as const;
          }
          const written = yield* write(current, token);
          // Chosen while it was being written: whoever chose may have looked for copies before this
          // one was there.
          if (yield* usesTools(current)) {
            yield* dropUnallowed(service, handover, current);
            return "superseded" as const;
          }
          return written;
        })
      );
      if (result !== "renewed") {
        return result;
      }
    }
    yield* Effect.logWarning(
      `${service.id}'s declared copy was not written: its credential changed ${MAX_FETCHES} times meanwhile`
    );
    return "superseded" as const;
  }
);

/**
 * Store the review with the copy only after the write succeeds. A failed write leaves no
 * permission for a later check to retry on its own.
 */
export const writeReviewed = Effect.fn("connect.declared.writeReviewed")(
  function* writeReviewed(
    service: Service,
    handover: Handover,
    record: AccountRecord,
    review: Reviewed
  ) {
    const result = yield* writeFresh(
      service,
      handover,
      record,
      (current, token) =>
        putReviewed(service, handover, current, review, token, true)
    );
    return result === "superseded" ? "changed" : result;
  }
);

/**
 * Notes what handing an account's copy over came to, for a service it has on. Open pages are told once
 * connect's own next try failed too, and when the copy is there after all.
 */
const noteHandOver = Effect.fnUntraced(function* noteHandOver(
  service: Service,
  record: AccountRecord,
  isThere: boolean
) {
  if (!(service.id in onOf(record))) {
    return;
  }
  const { missed } = yield* InUse;
  const key = useKey(service.id, record);
  const times = isThere ? 0 : (missed.get(key) ?? 0) + 1;
  const isNews = isThere ? missed.delete(key) : times === 2;
  if (!isThere) {
    missed.set(key, times);
  }
  if (isNews) {
    yield* rereadPages;
  }
});

/** Renew a copy only while what lets its account write it still stands. */
const updateCopy = Effect.fn("connect.declared.updateCopy")(
  function* updateCopy(
    service: Service,
    handover: Handover,
    record: AccountRecord,
    replace: string | undefined,
    permission: Permission
  ) {
    return yield* writeFresh(service, handover, record, (current, token) =>
      permission === "declared"
        ? permissionFor(service, handover, current).pipe(
            Effect.flatMap((now) =>
              now === "declared"
                ? put(service, handover, current, token, replace)
                : Effect.succeed("superseded" as const)
            )
          )
        : putReviewed(service, handover, current, permission, token, false)
    ).pipe(
      Effect.tapCause(() => noteHandOver(service, record, false)),
      // One a newer sign-in overtook says nothing: that one writes its own.
      Effect.tap((outcome) =>
        outcome === "superseded"
          ? Effect.void
          : noteHandOver(
              service,
              record,
              outcome === "written" || outcome === "same"
            )
      )
    );
  }
);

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
    // As the store has it, readers included, when its last write was never read back.
    const held = yield* settled(copy.value);
    const name = yield* nameFor(service, handover, record.account);
    const elsewhere = !sameName(held.secret, name);
    // A write that changed only the readers cannot be told from the one before: either's count.
    const readers = [...copy.value.readers, ...held.readers];
    const readByOthers = readers.some(
      (reader) => !handover.readers.includes(reader)
    );
    if (elsewhere || readByOthers) {
      yield* takeBack(copy.value);
    }
  }
);

/**
 * What an account may write now, once a copy it may not write is seen to: taken back, its allow
 * ended, or left as it is.
 */
const mayWrite = Effect.fn("connect.declared.mayWrite")(function* mayWrite(
  service: Service,
  handover: Handover,
  listed: AccountRecord
) {
  // The default can have moved since the accounts were listed, and the copy with it.
  const record = yield* stillFor(service, handover, listed);
  if (record === undefined) {
    return;
  }
  const permission = yield* permissionFor(service, handover, record);
  if (permission === undefined) {
    if (handover.onAllow === true) {
      yield* dropUnallowed(service, handover, record);
      return;
    }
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
  return { permission, record };
});

/**
 * The key given once on the page since the account began, while the copy still holds it: it is newer
 * than the account's own, which takes it over (declared-takeover.ts) and is not written over it. Only
 * where the entry takes kept keys over; a key the person gives now is written whatever is there.
 */
export const givenSince = Effect.fn("connect.declared.givenSince")(
  function* givenSince(service: Service, record: AccountRecord) {
    const declared = yield* acceptedFor(service.id);
    const copy = Option.getOrUndefined(yield* copies.get(service.id));
    return declared?.entry.takes_kept === true &&
      copy?.account === "" &&
      Date.parse(copy.at) > Date.parse(record.began_at ?? record.connected_at)
      ? yield* holdsOurs(yield* settled(copy))
      : Option.none<Redacted.Redacted>();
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
    listed: AccountRecord
  ) {
    const may = yield* oneChange(mayWrite(service, handover, listed));
    if (
      may !== undefined &&
      Option.isNone(yield* givenSince(service, may.record))
    ) {
      yield* updateCopy(
        service,
        handover,
        may.record,
        undefined,
        may.permission
      );
    }
  }
);

/**
 * Whose credential a fixed-name copy holds beside the suite's default account: its own (`moved`),
 * possibly its own, since the write was never read back and cannot be read now (`unread`),
 * another account's (`other`), or nobody's.
 */
const holds = Effect.fnUntraced(function* holds(
  copy: Copy,
  record: AccountRecord
) {
  const { writing } = copy;
  if (writing === undefined) {
    return isFor(copy, record) ? ("moved" as const) : ("other" as const);
  }
  return yield* settled(copy).pipe(
    Effect.flatMap((held) =>
      holdsOurs(held).pipe(
        Effect.map((ours) => {
          if (Option.isNone(ours)) {
            return "none" as const;
          }
          return isFor(held, record) ? ("moved" as const) : ("other" as const);
        })
      )
    ),
    Effect.catchTag("TokenStoreFailed", () =>
      Effect.succeed(
        isFor(writing, record) ? ("unread" as const) : ("other" as const)
      )
    )
  );
});

/** Whether an account that has services on does not have this one: it was turned off, or never on. */
const turnedOff = (service: Service, record: AccountRecord) => {
  const on = onOf(record);
  return Object.keys(on).length > 0 && !(service.id in on);
};

/**
 * The services of a suite never use two accounts at once: when some of its fixed-name copies hold
 * the default account's credential, or may, those that hold another's are taken back, and the next
 * check writes them. While none has moved, all keep the account they had.
 */
const settleSuite = Effect.fn("connect.declared.settleSuite")(
  function* settleSuite(suite: string) {
    let moved = false;
    const others: Copy[] = [];
    const off: Copy[] = [];
    for (const { service, handover } of yield* defaultCopies(suite)) {
      const [record] = yield* accountsFor(service, handover);
      const copy = Option.getOrUndefined(yield* copies.get(service.id));
      if (record === undefined || copy === undefined) {
        continue;
      }
      const held = yield* holds(copy, record);
      if (held === "moved" && turnedOff(service, record)) {
        // Its own, of a service the person has turned off since: it can never be renewed.
        off.push(copy);
      } else if (held === "other") {
        others.push(copy);
      } else if (held !== "none") {
        moved = true;
      }
    }
    for (const copy of moved ? [...others, ...off] : off) {
      yield* takeBack(copy).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            `${copy.service}'s declared copy could not be taken back`,
            cause
          )
        )
      );
    }
  }
);

/** A default change concerns only the copies of that suite that follow its default. */
const moveDefaultCopies = Effect.fn("connect.declared.moveDefaultCopies")(
  function* moveDefaultCopies(suite: string) {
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
    yield* oneChange(settleSuite(suite));
  }
);

/** After one service's copy was written on its own, the suite's others follow the same account. */
export const moveSiblings = Effect.fn("connect.declared.moveSiblings")(
  function* moveSiblings(suite: string) {
    if ((yield* defaultCopies(suite)).length > 1) {
      yield* moveDefaultCopies(suite);
    }
  }
);

/**
 * Whether an account a copy was written for is gone: connect keeps no account of that name any
 * more, or has made another under it since.
 */
const accountGone = Effect.fn("connect.declared.accountGone")(
  function* accountGone(copy: Copy) {
    const service = yield* services.get(copy.service);
    if (copy.account === "" || Option.isNone(service)) {
      return false;
    }
    const records = yield* accountsOf(suiteOf(service.value));
    // A store that cannot answer leaves the last value read back to go by.
    const held = yield* settled(copy).pipe(
      Effect.catchTag("TokenStoreFailed", () => Effect.succeed(copy))
    );
    return !records.some((record) => isFor(held, record));
  }
);

/**
 * Whether the agents of the account a copy was written for use the service's own tools: whoever
 * holds the copy would go past them, so it goes whatever the file says.
 */
const pastTheTools = Effect.fn("connect.declared.pastTheTools")(
  function* pastTheTools(copy: Copy) {
    const service = yield* services.get(copy.service);
    if (Option.isNone(service)) {
      return false;
    }
    for (const record of yield* accountsOf(suiteOf(service.value))) {
      if (isFor(copy, record) && (yield* usesTools(record))) {
        return true;
      }
    }
    return false;
  }
);

/** Whether an accepted entry still keeps a copy under this key, for an account there is now. */
const stillWanted = Effect.fn("connect.declared.stillWanted")(
  function* stillWanted(copy: Copy) {
    const declared = yield* acceptedFor(copy.service);
    const service = Option.getOrUndefined(yield* services.get(copy.service));
    if (declared?.handover === undefined || service === undefined) {
      return false;
    }
    const { entry, handover } = declared;
    // One given once, before its entry kept accounts, waits to be taken over (declared-takeover.ts).
    const waits = entry.takes_kept === true && copy.account === "";
    return entry.kind === "one_time" || waits
      ? copy.key === copy.service
      : (yield* accountsFor(service, handover)).some(
          (record) =>
            copy.key ===
            deliveryKey(copy.service, record.account, perAccountCopy(handover))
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
  function* mayTakeBack(copy: Copy, readable: boolean) {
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
    return (
      (yield* acceptedFor(copy.service)) !== undefined &&
      !(yield* stillWanted(copy))
    );
  }
);

/** Takes back one kept copy, or what it left under other names, as its record stands now. */
const reviseCopy = Effect.fn("connect.declared.reviseCopy")(
  function* reviseCopy(key: string, readable: boolean) {
    const copy = Option.getOrUndefined(yield* copies.get(key));
    if (copy === undefined) {
      return;
    }
    if ((yield* pastTheTools(copy)) || (yield* mayTakeBack(copy, readable))) {
      yield* takeBack(copy);
      return;
    }
    const looked = yield* givenBack(copy);
    if (readable && leftOf(looked).length > 0) {
      // Copies left under names it moved from: tried again at every check while the file reads.
      yield* letGo(looked);
    }
  }
);

/**
 * Keep every declared copy current, or take it back: one whose entry or description is gone,
 * whose name or readers the declaration changed, or whose account was removed. Runs with
 * connect's scheduled check, at start, and after a key is pasted or an account removed.
 */
export const syncDeclared = Effect.fn("connect.syncDeclared")(
  function* syncDeclared() {
    const { missed } = yield* InUse;
    const before = [...missed];
    const entries = yield* acceptedEntries();
    // A delivery of a declared id that is already its copy changes hands; any other is left as
    // it is, never deleted, and refuses the entry at the next start.
    for (const { entry, handover, id } of entries) {
      yield* oneChange(
        deliveriesFor(entry.description, handover).pipe(
          Effect.flatMap((found) =>
            "handed" in found && handover !== undefined
              ? takeOverDeliveries(id, handover, found.handed, found.done)
              : Effect.void
          )
        )
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(`could not hand ${id}'s deliveries over`, cause)
        )
      );
    }
    const suites = new Set(
      (yield* defaultCopies()).map(({ service }) => suiteOf(service))
    );
    for (const suite of suites) {
      yield* settleFollowed(suite);
    }
    const known = yield* services.list;
    for (const { entry, handover, id } of entries) {
      const service = known.find((each) => each.id === id);
      if (
        handover === undefined ||
        service === undefined ||
        entry.kind === "one_time"
      ) {
        continue;
      }
      for (const record of yield* accountsFor(service, handover)) {
        yield* keepCurrent(service, handover, record).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`could not keep ${id}'s declared copy`, cause)
          )
        );
      }
    }
    for (const [key, times] of before) {
      // Not tried again, as where its account is gone or needs a sign-in: there is no copy to try.
      if (missed.get(key) === times) {
        missed.delete(key);
      }
    }
    for (const suite of suites) {
      yield* oneChange(settleSuite(suite));
    }
    const readable = yield* fileReadable();
    for (const { key, service } of yield* copies.list) {
      yield* oneChange(reviseCopy(key, readable)).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            `could not take back ${service}'s declared copy`,
            cause
          )
        )
      );
    }
    yield* oneChange(forgetPlaces).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not forget a removed account's number", cause)
      )
    );
  }
);

/**
 * Connect's own next try, sooner than the scheduled round, once for each copy that failed a first time:
 * a person who just gave a key looks at its row now.
 */
export const tryMissedAgain = Effect.gen(function* tryMissedAgain() {
  const { missed } = yield* InUse;
  if (![...missed.values()].includes(1)) {
    return;
  }
  yield* syncDeclared();
});

/** Changes to a suite take effect immediately for reviews, including a change of default. */
export const reconcileReviews = Effect.fn("connect.declared.reconcileReviews")(
  function* reconcileReviews(suite: string, defaultChanged?: boolean) {
    yield* settleFollowed(suite);
    const entries = yield* acceptedEntries();
    if (
      entries.some(
        ({ entry, handover }) =>
          handover?.onAllow === true && suiteOf(entry.description) === suite
      )
    ) {
      yield* syncDeclared();
    } else if (defaultChanged === true) {
      yield* moveDefaultCopies(suite);
    }
  }
);

/**
 * What is kept under this copy's name that connect did not write: nothing, a secret `fits` takes, or
 * one it does not. The value is read here and goes no further.
 */
export const keptThere = Effect.fn("connect.declared.keptThere")(
  function* keptThere(
    key: string,
    secret: string,
    fits: (value: string) => boolean
  ) {
    const copy = yield* copies.get(key);
    if (Option.isSome(copy) && (yield* holdsCopy(copy.value, secret))) {
      return "nothing" as const;
    }
    const found = yield* (yield* TokenStore).read(secret);
    if (Option.isNone(found)) {
      return "nothing" as const;
    }
    // A script often stores a line break after a key, which its reader trims.
    return fits(Redacted.value(found.value).trim())
      ? ("fits" as const)
      : ("unlike" as const);
  }
);

/** Whether a secret connect did not write is kept under this copy's name now. */
export const keptElsewhere = (key: string, secret: string) =>
  keptThere(key, secret, () => true).pipe(
    Effect.map((kept) => kept !== "nothing")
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

/** Hands an account on to the other services of its suite that keep a copy of its own. */
const handOnToOthers = Effect.fnUntraced(function* handOnToOthers(
  service: Service,
  record: AccountRecord
) {
  for (const other of yield* otherOwnCopies(record, service)) {
    yield* keepCurrent(other.service, other.handover, record).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          `could not keep ${other.service.id}'s declared copy`,
          cause
        )
      )
    );
  }
});

/**
 * After a pasted key or a sign-in connected `record`: its copy, over a secret kept elsewhere only
 * when the person confirmed it for this very paste or sign-in and that secret's name (`replace`).
 */
export const copyPasted = Effect.fn("connect.declared.copyPasted")(
  function* copyPasted(
    service: Service,
    record: AccountRecord,
    replace: string | undefined
  ) {
    const declared = yield* acceptedFor(service.id);
    const handover = declared?.handover;
    // Only an account the copy is for: every account of the suite, or the one it names.
    if (handover === undefined) {
      return "same";
    }
    yield* settleFollowed(suiteOf(service));
    // The persisted account includes the generation assigned when the sign-in was committed.
    const current = (yield* accountsFor(service, handover)).find(
      (each) => each.account === record.account
    );
    if (current === undefined) {
      return "same";
    }
    // The mark this very sign-in or key left says whether it began on the page.
    const permission = yield* permissionFor(
      service,
      handover,
      handover.onAllow ? current : record
    );
    if (permission !== undefined) {
      const outcome = yield* updateCopy(
        service,
        handover,
        current,
        replace,
        permission
      ).pipe(Effect.tapError(() => handOnToOthers(service, current)));
      yield* moveSiblings(suiteOf(service));
      yield* handOnToOthers(service, current);
      // A newer choice or sign-in of the person's came first, and writes its own copy.
      return outcome === "superseded" ? "same" : outcome;
    }
    if (!handover.onAllow) {
      return "not_begun_on_page";
    }
    yield* oneChange(mayWrite(service, handover, current));
    yield* handOnToOthers(service, current);
    return "awaits_allow";
  }
);

/** A one_time key, kept only as its copy: no account, no check, no identity. */
export const giveOnce = Effect.fn("connect.declared.giveOnce")(
  function* giveOnce(
    service: Service,
    handover: Handover,
    key: Redacted.Redacted,
    replace: string | undefined
  ) {
    const result = yield* oneChange(
      put(service, handover, undefined, key, replace)
    );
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
  return yield* settled(copy.value).pipe(
    Effect.flatMap((held) =>
      holdsOurs(held).pipe(Effect.map(Option.map(() => held.at)))
    ),
    Effect.catchTag("TokenStoreFailed", () =>
      Effect.succeed(Option.none<string>())
    )
  );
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
