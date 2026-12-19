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
import { Effect, Option, Schema } from "effect";

import { accountFor, accountsOf, now, services, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { DeclaredAttempts } from "./declared-attempts.ts";
import {
  acceptedEntries,
  acceptedFor,
  fileReadable,
  inFile,
  perAccountCopy,
} from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { overlap, patternOf } from "./declared-names.ts";
import { deliveries, freshToken } from "./deliver.ts";
import type { AllowedDelivery } from "./deliver.ts";
import { deliveryKey, nameTaken, secretFor } from "./delivery-rules.ts";
import { fingerprintOf, holdsOurs } from "./delivery-secrets.ts";
import { collection } from "./records.ts";
import { accountOf, secretRef, TokenStore } from "./token-store.ts";

/** A copy connect wrote: where, for whom, and a fingerprint of what it wrote. */
const CopySchema = Schema.Struct({
  /** The service's id, and the account's after a colon when it is one per account. */
  key: Schema.String,
  service: Schema.String,
  /** The account whose credential it is; empty for a one_time key, which has none. */
  account: Schema.String,
  secret: Schema.String,
  readers: Schema.Array(Schema.String),
  written: Schema.String,
  /** When connect last wrote it. */
  at: Schema.String,
});
type Copy = typeof CopySchema.Type;

const copies = collection("connect.declared-copies", CopySchema);

/** What putting a copy came to. */
export type Put =
  | "written"
  | "same"
  | "kept_elsewhere"
  | "name_taken"
  | "unconfirmed";

const sameReaders = (a: readonly string[], b: readonly string[]) =>
  [...a].toSorted().join(",") === [...b].toSorted().join(",");

/** The copy's name for an account: the declared name, with the account in it when per account. */
export const nameFor = (handover: Handover, account: string) =>
  perAccountCopy(handover)
    ? secretFor(handover.secret, account)
    : handover.secret;

/** Delete the copy connect wrote, if it still holds what connect wrote, and forget it. */
const takeBack = Effect.fn("connect.declared.takeBack")(function* takeBack(
  copy: Copy
) {
  if (Option.isSome(yield* holdsOurs(copy))) {
    yield* (yield* TokenStore).remove(copy.secret);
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
  yield* copies.set(key, {
    account,
    at: yield* now,
    key,
    readers: [...handover.readers],
    secret,
    service: service.id,
    written: next,
  });
  // Only now the copy under its old name, and only while it holds what connect wrote there.
  if (moved && Option.isSome(before) && Option.isSome(old)) {
    yield* store.remove(before.value.secret);
  }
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
    if (yield* accountGone(copy)) {
      return true;
    }
    if (!readable) {
      return false;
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
 * Whether a key connect did not write is kept where this account's declared copy would go: a
 * store that cannot say counts as not, and the sign-in is judged again when it finishes.
 */
export const keptElsewhereFor = Effect.fn("connect.declared.keptElsewhereFor")(
  function* keptElsewhereFor(service: Service, account: string) {
    const handover = (yield* acceptedFor(service.id))?.handover;
    if (handover === undefined) {
      return false;
    }
    return yield* keptElsewhere(
      deliveryKey(service.id, account, perAccountCopy(handover)),
      nameFor(handover, account)
    ).pipe(Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false)));
  }
);

/**
 * Before a pasted key is kept: refused when its copy's one name holds a secret connect did not
 * write and the person did not confirm replacing it. A copy per account is judged once the
 * account is named, after the key's check.
 */
export const mayPaste = Effect.fn("connect.declared.mayPaste")(
  function* mayPaste(service: Service, consent: string | undefined) {
    const declared = yield* acceptedFor(service.id);
    const handover = declared?.handover;
    if (handover === undefined || perAccountCopy(handover)) {
      return true;
    }
    if (!(yield* keptElsewhere(service.id, handover.secret))) {
      return true;
    }
    // Only a live consent for exactly this name; it is used when the copy is written.
    const name =
      consent === undefined
        ? Option.none<string>()
        : yield* (yield* DeclaredAttempts).consentFor(consent, service.id);
    return Option.contains(name, handover.secret);
  }
);

/**
 * Whether a service's sign-in ends in writing a declared copy: such a sign-in begins only from
 * connect's own page (declared-attempts.ts), never from a link or a form alone.
 */
export const writesDeclaredCopy = Effect.fn("connect.declared.writes")(
  function* writesDeclaredCopy(service: Service) {
    const declared = yield* acceptedFor(service.id);
    return (
      declared?.handover !== undefined &&
      (declared.entry.kind ?? "key") === "key" &&
      service.auth.type === "oauth2"
    );
  }
);

/** The name an account's copy of a declared service goes under, when it keeps one. */
export const copyNameOf = Effect.fn("connect.declared.copyNameOf")(
  function* copyNameOf(service: Service, account: string | undefined) {
    const handover = (yield* acceptedFor(service.id))?.handover;
    if (handover === undefined) {
      return Option.none<string>();
    }
    const whose =
      account ?? (yield* accountFor(suiteOf(service), handover.account));
    return Option.some(nameFor(handover, whose));
  }
);

/**
 * Uses a consent for an account's copy: whether `consent` was given for exactly the name that
 * account's copy goes under. Once, whatever it answers.
 */
export const consented = Effect.fn("connect.declared.consented")(
  function* consented(
    service: Service,
    account: string,
    consent: string | undefined
  ) {
    if (consent === undefined) {
      return false;
    }
    const name = yield* copyNameOf(service, account);
    const attempts = yield* DeclaredAttempts;
    return Option.isSome(name)
      ? yield* attempts.takeConsent(consent, service.id, name.value)
      : yield* attempts.takeConsent(consent, service.id, "");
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

/**
 * What the deliveries a person allowed before an entry was declared come to: those of its own id
 * that are already its copy (the same name, the same reader, and still what connect wrote) are
 * handed over, and anything else refuses the entry, never deleting a thing: a delivery of its id
 * kept elsewhere or for someone else (delivery_elsewhere), or another service's delivery under a
 * name its copy could be (name_delivered).
 */
export const deliveriesFor = Effect.fn("connect.declared.deliveriesFor")(
  function* deliveriesFor(id: string, handover: Handover | undefined) {
    const handed: AllowedDelivery[] = [];
    const pattern =
      handover === undefined ? undefined : patternOf(handover.secret);
    for (const delivery of yield* deliveries.list) {
      if (delivery.service !== id) {
        if (
          pattern !== undefined &&
          overlap(pattern, { literal: delivery.secret })
        ) {
          return { reason: "name_delivered" as const };
        }
        continue;
      }
      const same =
        handover !== undefined &&
        delivery.secret === nameFor(handover, delivery.account) &&
        sameReaders([delivery.worker], handover.readers) &&
        Option.isSome(yield* holdsOurs(delivery));
      if (!same) {
        return { reason: "delivery_elsewhere" as const };
      }
      handed.push(delivery);
    }
    return { handed };
  }
);

/** The deliveries handed over: each becomes the entry's copy as it stands, and nothing is written. */
export const takeOverDeliveries = Effect.fn("connect.declared.takeOver")(
  function* takeOverDeliveries(
    id: string,
    handover: Handover,
    handed: readonly AllowedDelivery[]
  ) {
    for (const delivery of handed) {
      const key = deliveryKey(id, delivery.account, perAccountCopy(handover));
      yield* copies.set(key, {
        account: delivery.account,
        at: delivery.confirmed_at,
        key,
        readers: [...handover.readers],
        secret: delivery.secret,
        service: id,
        written: delivery.written,
      });
      yield* deliveries.remove(delivery.key);
      yield* Effect.logInfo(`delivery handed to the declaration: ${id}`);
    }
  }
);
