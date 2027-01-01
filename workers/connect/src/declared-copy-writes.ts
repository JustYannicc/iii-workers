// Writing and deleting one declared copy, so that connect always knows a value of its own. A
// value is recorded before it is written: when the store takes it but cannot be read back, or
// connect stops in between, the record still tells it from a key someone else keeps there, and it
// is written over or deleted like any other copy. Which accounts a copy is for, and whether it
// may be written, is declared-copies.ts's to say.
import { Effect, Option, Redacted, Semaphore } from "effect";

import { now } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import {
  allowCovers,
  copies,
  holderOf,
  isOf,
  isUnseen,
  leftOf,
  sameHolder,
  sameName,
  sameReaders,
  valuesOf,
} from "./declared-copy-records.ts";
import type {
  Copy,
  Leftover,
  Reviewed,
  Written,
} from "./declared-copy-records.ts";
import { perAccountCopy } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { keep } from "./declared-leftovers.ts";
import { nameToWrite } from "./declared-places.ts";
import { forgetUse } from "./declared-use.ts";
import { deliveryKey, nameTaken } from "./delivery-rules.ts";
import { fingerprintOf, holdsOurs } from "./delivery-secrets.ts";
import { rereadPages } from "./pages-reread.ts";
import { readBy, TokenStore } from "./token-store.ts";
import { beforeUse } from "./token-use.ts";

/**
 * One change of the declared copies at a time: what decides a write or a delete is read again
 * inside it, so a check that began earlier never undoes a newer choice. An engine runs one connect.
 * A credential is fetched before it, never inside, since renewing one asks the service.
 */
export const oneChange = Semaphore.withPermits(Semaphore.makeUnsafe(1), 1);

const sameValue = (
  a: Option.Option<Redacted.Redacted>,
  b: Option.Option<Redacted.Redacted>
) =>
  Option.isSome(a) &&
  Option.isSome(b) &&
  Redacted.value(a.value) === Redacted.value(b.value);

/** The value of connect's the store has under `name`, when one of these is it. */
const oursAt = Effect.fnUntraced(function* oursAt(
  values: readonly Leftover[],
  name: string
) {
  for (const value of values) {
    if (sameName(value.secret, name)) {
      const held = yield* holdsOurs(value);
      if (Option.isSome(held)) {
        return held;
      }
    }
  }
  return Option.none<Redacted.Redacted>();
});

/** Whether the secret under a copy's name is a value connect wrote for it. */
export const holdsCopy = Effect.fn("connect.declared.holdsCopy")(
  function* holdsCopy(copy: Copy, name: string) {
    return Option.isSome(yield* oursAt(valuesOf(copy), name));
  }
);

/** Those of a secret's readers who may read what is written over it. */
const staying = (had: readonly string[], next: Pick<Written, "readers">) =>
  had.filter((reader) => next.readers.includes(reader));

/**
 * Gives a secret connect took readers off and did not write them back, while it still has just those
 * who stayed: one somebody made anew meanwhile has its own. Once only: whoever closes it after keeps
 * it closed.
 */
const reopened = Effect.fnUntraced(function* reopened(
  name: string,
  readers: readonly string[],
  stay: readonly string[]
) {
  const store = yield* TokenStore;
  if (
    Option.exists(yield* store.readersOf(name), (there) =>
      sameReaders(there, stay)
    )
  ) {
    yield* store.setReaders(name, readers);
  }
});

/**
 * A copy's record once a write that was cut off is looked at for whom it closed the secret to: what
 * is somebody else's still is read again by whoever read it before. Connect's own stays closed until
 * it is written again.
 */
export const givenBack = Effect.fn("connect.declared.givenBack")(
  function* givenBack(copy: Copy) {
    if (copy.writing?.readers_before === undefined) {
      return copy;
    }
    const { readers_before: readers, ...writing } = copy.writing;
    if (!(yield* holdsCopy(copy, writing.secret))) {
      yield* reopened(writing.secret, readers, staying(readers, writing));
    }
    const looked: Copy = { ...copy, writing };
    yield* copies.set(copy.key, looked);
    return looked;
  }
);

/** The copy kept under a key, a write that was cut off looked at first. */
const lookedAt = Effect.fnUntraced(function* lookedAt(key: string) {
  const kept = yield* copies.get(key);
  return Option.isSome(kept) ? yield* givenBack(kept.value) : undefined;
});

/** Delete the copy connect wrote, if it still holds what connect wrote, and forget it. */
export const takeBack = Effect.fn("connect.declared.takeBack")(
  function* takeBack(copy: Copy) {
    // Revocation stands even if the store is down. Keep the fingerprint to retry deletion.
    const { reviewed, ...revoked } = copy;
    if (reviewed !== undefined) {
      yield* copies.set(copy.key, revoked);
    }
    for (const value of valuesOf(copy)) {
      if (Option.isSome(yield* holdsOurs(value))) {
        yield* (yield* TokenStore).remove(value.secret);
      }
    }
    yield* givenBack(revoked);
    yield* copies.remove(copy.key);
    yield* forgetUse(copy.service, copy.holder?.account_id);
    yield* Effect.logInfo(`declared copy taken back: ${copy.service}`);
  }
);

type Decision = Pick<Copy, "allowed"> & { readonly reviewed?: Reviewed };

/**
 * A fixed name can move to another account. Carry a handed-over Allow forward only
 * when it still covers the account, credential and destination being written.
 */
const decisionFor = (
  before: Copy | undefined,
  record: AccountRecord | undefined,
  name: string,
  handover: Handover,
  reviewed?: Reviewed
): Decision => {
  if (reviewed !== undefined) {
    return { reviewed };
  }
  if (
    record !== undefined &&
    before !== undefined &&
    isOf(before, record) &&
    before.allowed !== undefined &&
    allowCovers(before.allowed, record, name, handover.readers)
  ) {
    return { allowed: before.allowed };
  }
  return {};
};

export const sameReview = (copy: Copy, account: string, review?: Reviewed) =>
  copy.account === account &&
  copy.reviewed?.account_id === review?.account_id &&
  copy.reviewed?.identity === review?.identity &&
  copy.reviewed?.template === review?.template &&
  copy.reviewed?.scopes === review?.scopes;

/** Whether a copy read back before is already all that would be written. */
const unchanged = (copy: Copy, next: Written, decision: Decision) =>
  copy.writing === undefined &&
  sameReaders(copy.readers, next.readers) &&
  copy.written === next.written &&
  sameHolder(copy.holder, next.holder) &&
  copy.allowed === decision.allowed &&
  sameReview(copy, next.account, decision.reviewed);

/** Whether two values are of one account, by its id when both say it: a rename keeps it. */
const sameAccount = (a: Written, b: Written) =>
  a.holder?.account_id === undefined || b.holder?.account_id === undefined
    ? a.account === b.account
    : a.holder.account_id === b.holder.account_id;

/**
 * What was known of a copy's use is void once it is another than each of these: of another account or
 * sign-in, by another Allow, or there for the first time. A page that read its list until now is told.
 */
const voidIfAnother = Effect.fnUntraced(function* voidIfAnother(
  service: string,
  before: readonly (Copy | undefined)[],
  next: Written,
  { reviewed }: Decision
) {
  const isSame = before.every(
    (copy) =>
      copy !== undefined &&
      !isUnseen(copy) &&
      sameAccount(copy, next) &&
      copy.holder?.grant === next.holder?.grant &&
      copy.reviewed?.scopes === reviewed?.scopes
  );
  if (!isSame) {
    yield* forgetUse(service, next.holder?.account_id);
    yield* rereadPages;
  }
});

/**
 * The copy as the store has it, once a write that was never read back is looked at: the value
 * being written when the store took it, with the one before it left behind if that has another
 * name, else the one before it. A store that cannot answer fails, and the record keeps both.
 */
export const settled = Effect.fn("connect.declared.settled")(function* settled(
  copy: Copy
) {
  const { writing: cutOff, ...before } = copy;
  if (cutOff === undefined || Option.isNone(yield* holdsOurs(cutOff))) {
    return before;
  }
  const { readers_before: _closed, ...writing } = cutOff;
  // What a person decided was for the account before: it stays only when that is the same one.
  const { allowed: _allowed, reviewed: _reviewed, ...undecided } = before;
  const taken: Copy = {
    ...(sameAccount(copy, writing) ? before : undecided),
    ...writing,
  };
  return sameName(copy.secret, writing.secret)
    ? taken
    : {
        ...taken,
        leaving: [
          ...leftOf(copy),
          { secret: copy.secret, written: copy.written },
        ],
      };
});

/** The value to write, as its record names it before the store has it. */
const valueFor = Effect.fnUntraced(function* valueFor(
  record: AccountRecord | undefined,
  secret: string,
  readers: readonly string[],
  value: Redacted.Redacted
) {
  const next: Written = {
    account: record?.account ?? "",
    at: yield* now,
    readers: [...readers],
    secret,
    written: yield* fingerprintOf(value),
  };
  return record === undefined ? next : { ...next, holder: holderOf(record) };
});

/** What is under a copy's name before it is written, and whether connect wrote it. */
interface There {
  readonly held: Option.Option<Redacted.Redacted>;
  readonly isOurs: boolean;
}

/**
 * Writes `next` over exactly what is there, reads it back and lets its readers read it. Its record names
 * it first, and says it is being written until all of that is done, so nothing is let go of before
 * and the next round does what was left.
 *
 * The store names readers when a secret is made and keeps them when its value is swapped. So those
 * `next` does not name are taken off before it is written, and those it is for are let in after:
 * whoever is let go of never reads the new value, nor whoever is new the old one, and who may read
 * both reads on. For somebody else's secret the record says who read it before, until the new value
 * is seen there: they have it back when it is not written. Whoever is let go of a copy of connect's
 * own never does.
 */
const writeOver = Effect.fn("connect.declared.writeOver")(function* writeOver(
  copy: { readonly key: string; readonly service: string },
  before: Copy | undefined,
  next: Written,
  value: Redacted.Redacted,
  { held: expected, isOurs }: There,
  record: AccountRecord | undefined
) {
  const store = yield* TokenStore;
  const isThere = Option.isSome(expected);
  const had = isThere
    ? Option.getOrElse(
        yield* store.readersOf(next.secret),
        (): readonly string[] => []
      )
    : [];
  const stay = staying(had, next);
  const isNarrower = stay.length < had.length;
  const isLent = isNarrower && !isOurs;
  const recorded = (writing: NonNullable<Copy["writing"]>) =>
    copies.set(copy.key, { ...(before ?? { ...next, ...copy }), writing });
  yield* recorded(isLent ? { ...next, readers_before: had } : next);
  // Whether it is read again by whoever read it. Narrowed, it is read by nobody it should not, and
  // the record goes on saying who did.
  const reopen = isLent
    ? reopened(next.secret, had, stay).pipe(
        Effect.as(true),
        Effect.catchTag("TokenStoreFailed", (failure) =>
          Effect.logWarning(
            "a secret connect did not write over is given its readers back at the next check",
            failure
          ).pipe(Effect.as(false))
        )
      )
    : Effect.succeed(true);
  const isMade = yield* (
    isNarrower ? store.setReaders(next.secret, stay) : Effect.void
  ).pipe(
    Effect.andThen(record === undefined ? Effect.void : beforeUse(record)),
    Effect.andThen(store.write(next.secret, value, expected, next.readers)),
    Effect.tapError(() =>
      Effect.gen(function* notWritten() {
        // It may have been written all the same: only what is still the old value is given back.
        const there = yield* store.read(next.secret);
        if (sameValue(there, expected) && (yield* reopen)) {
          yield* recorded(next);
        }
      }).pipe(
        Effect.catchTag("TokenStoreFailed", () =>
          Effect.logWarning(
            "a secret connect could not write is not read by whoever read it until it is looked at again"
          )
        )
      )
    )
  );
  if (!isMade) {
    // Someone else's write came first, so nothing of this one is there.
    if (yield* reopen) {
      yield* before === undefined
        ? copies.remove(copy.key)
        : copies.set(copy.key, before);
    }
    return "kept_elsewhere";
  }
  const back = yield* store.read(next.secret);
  if (
    Option.isNone(back) ||
    (yield* fingerprintOf(back.value)) !== next.written
  ) {
    return "unconfirmed";
  }
  if (isLent) {
    // Connect's own by now: whoever read it before has no claim to what is written there later.
    yield* recorded(next);
  }
  if (isThere) {
    yield* readBy(next.secret, next.readers);
  }
  return "written";
});

/**
 * Write `value` as the copy for `key`: over what connect wrote there last (its fingerprint
 * record), and over a secret someone else keeps there, the same value or not, only when `replace`,
 * the name a person confirmed it for, is this very name. A copy the declaration moved to another name is let go of
 * only once the new one is written and read back. Runs inside `oneChange`.
 */
export const put = Effect.fn("connect.declared.put")(function* put(
  service: Service,
  handover: Handover,
  record: AccountRecord | undefined,
  value: Redacted.Redacted,
  replace: string | undefined,
  reviewed?: Reviewed
) {
  const account = record?.account ?? "";
  const key = deliveryKey(service.id, account, perAccountCopy(handover));
  const stored = yield* lookedAt(key);
  const before = stored === undefined ? undefined : yield* settled(stored);
  const declaredName = yield* nameToWrite(service, handover, account);
  const known = before === undefined ? [] : [before, ...leftOf(before)];
  // A name that differs only in case is the same name: kept as connect wrote it, never moved.
  // One it moved away from and back to is still connect's while it holds what was left there.
  const secret =
    known.find((each) => sameName(each.secret, declaredName))?.secret ??
    declaredName;
  if ((yield* nameTaken(secret)) !== undefined) {
    return "name_taken";
  }
  // A copy the declaration moved to another name keeps its old one until the new one is written
  // and read back; one whose readers changed is written again where it is.
  const moved = before !== undefined && before.secret !== secret;
  const movedOurs = moved && Option.isSome(yield* holdsOurs(before));
  const ours = yield* oursAt(known, secret);
  const next = yield* valueFor(record, secret, handover.readers, value);
  const decision = decisionFor(
    before,
    record,
    declaredName,
    handover,
    reviewed
  );
  if (
    stored !== undefined &&
    !moved &&
    Option.isSome(ours) &&
    unchanged(stored, next, decision)
  ) {
    // Written before connect set the readers itself, or cut off before it did: put right.
    yield* readBy(secret, next.readers);
    return "same";
  }
  // Someone else's, whatever it holds: only connect's own record of what it wrote makes a
  // secret connect's. Without the person's replace it is neither written, given other readers,
  // recorded as connect's, nor ever deleted.
  const there = Option.isSome(ours)
    ? ours
    : yield* (yield* TokenStore).read(secret);
  if (Option.isNone(ours) && Option.isSome(there) && replace !== declaredName) {
    return "kept_elsewhere";
  }
  const copy = { key, service: service.id };
  const result = yield* writeOver(
    copy,
    before,
    next,
    value,
    {
      held: there,
      isOurs: Option.isSome(ours),
    },
    record
  );
  if (result === "written") {
    yield* keep(
      { ...next, ...decision, ...copy },
      Option.fromUndefinedOr(before),
      movedOurs
    );
    // A write the store took unseen is in `before` and not in what was recorded: another in either counts.
    yield* voidIfAnother(service.id, [stored, before], next, decision);
    yield* Effect.logInfo(`declared copy written: ${service.id}`);
  }
  return result;
});

/**
 * Makes a key somebody else kept under the copy's name connect's own, for the account that has that
 * very key: recorded as if connect had written it, then written as any copy is, which leaves it
 * alone when it is already right. Another value there by now, or none, is left as it is.
 */
export const claimKept = Effect.fn("connect.declared.claimKept")(
  function* claimKept(
    service: Service,
    handover: Handover,
    record: AccountRecord,
    value: Redacted.Redacted
  ) {
    return yield* oneChange(
      Effect.gen(function* claimed() {
        const store = yield* TokenStore;
        if ((yield* nameTaken(handover.secret)) !== undefined) {
          return "name_taken";
        }
        const kept = Option.getOrUndefined(yield* store.read(handover.secret));
        if (
          kept === undefined ||
          Redacted.value(kept).trim() !== Redacted.value(value)
        ) {
          return "kept_elsewhere";
        }
        const readers = yield* store.readersOf(handover.secret);
        // What the copy before has under other names is still connect's to delete.
        const stored = yield* lookedAt(service.id);
        const leaving = (stored === undefined ? [] : valuesOf(stored))
          .filter((each) => !sameName(each.secret, handover.secret))
          .map(({ secret, written }) => ({ secret, written }));
        const claims: Copy = {
          ...(yield* valueFor(
            record,
            handover.secret,
            Option.getOrElse(readers, () => []),
            kept
          )),
          key: service.id,
          service: service.id,
        };
        yield* copies.set(
          service.id,
          leaving.length === 0 ? claims : { ...claims, leaving }
        );
        return yield* put(service, handover, record, value, undefined);
      })
    );
  }
);
