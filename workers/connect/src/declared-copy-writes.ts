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
  leftOf,
  nameFor,
  sameHolder,
  sameName,
  sameReaders,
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
import { deliveryKey, nameTaken } from "./delivery-rules.ts";
import { fingerprintOf, holdsOurs } from "./delivery-secrets.ts";
import { readBy, TokenStore } from "./token-store.ts";

/**
 * One change of the declared copies at a time: what decides a write or a delete is read again
 * inside it, so a check that began earlier never undoes a newer choice. An engine runs one connect.
 * A credential is fetched before it, never inside, since renewing one asks the service.
 */
export const oneChange = Semaphore.withPermits(Semaphore.makeUnsafe(1), 1);

/** Every value of connect's a copy's record names, wherever each was written. */
const valuesOf = (copy: Copy) => [
  copy,
  ...(copy.writing === undefined ? [] : [copy.writing]),
  ...leftOf(copy),
];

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

/** Delete the copy connect wrote, if it still holds what connect wrote, and forget it. */
export const takeBack = Effect.fn("connect.declared.takeBack")(
  function* takeBack(copy: Copy) {
    // Revocation stands even if the store is down. Keep the fingerprint to retry deletion.
    if (copy.reviewed !== undefined) {
      const { reviewed: _reviewed, ...revoked } = copy;
      yield* copies.set(copy.key, revoked);
    }
    for (const value of valuesOf(copy)) {
      if (Option.isSome(yield* holdsOurs(value))) {
        yield* (yield* TokenStore).remove(value.secret);
      }
    }
    yield* copies.remove(copy.key);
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
 * The copy as the store has it, once a write that was never read back is looked at: the value
 * being written when the store took it, with the one before it left behind if that has another
 * name, else the one before it. A store that cannot answer fails, and the record keeps both.
 */
export const settled = Effect.fn("connect.declared.settled")(function* settled(
  copy: Copy
) {
  const { writing, ...before } = copy;
  if (writing === undefined || Option.isNone(yield* holdsOurs(writing))) {
    return before;
  }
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

/**
 * Takes the readers `next` does not name off a secret that is there, before it holds the new value:
 * one of them never reads what is another worker's. Those it had.
 */
const narrowed = Effect.fnUntraced(function* narrowed(next: Written) {
  const had = Option.getOrElse(
    yield* (yield* TokenStore).readersOf(next.secret),
    (): readonly string[] => []
  );
  const stay = had.filter((reader) => next.readers.includes(reader));
  if (stay.length < had.length) {
    yield* readBy(next.secret, stay);
  }
  return had;
});

/**
 * Writes `next` over exactly `expected`, reads it back and lets its readers read it. Its record
 * names it first, and says it is being written until all of that is done, so nothing is let go of
 * before and the next round does what was left.
 */
const writeOver = Effect.fn("connect.declared.writeOver")(function* writeOver(
  copy: { readonly key: string; readonly service: string },
  before: Copy | undefined,
  next: Written,
  value: Redacted.Redacted,
  expected: Option.Option<Redacted.Redacted>
) {
  const store = yield* TokenStore;
  yield* copies.set(copy.key, {
    ...(before ?? { ...next, ...copy }),
    writing: next,
  });
  const isThere = Option.isSome(expected);
  const had = isThere ? yield* narrowed(next) : [];
  if (!(yield* store.write(next.secret, value, expected, next.readers))) {
    // Someone else's write came first, so nothing of this one is there, its readers included.
    if (isThere) {
      yield* readBy(next.secret, had);
    }
    yield* before === undefined
      ? copies.remove(copy.key)
      : copies.set(copy.key, before);
    return "kept_elsewhere";
  }
  const back = yield* store.read(next.secret);
  if (
    Option.isNone(back) ||
    (yield* fingerprintOf(back.value)) !== next.written
  ) {
    return "unconfirmed";
  }
  if (isThere) {
    yield* readBy(next.secret, next.readers);
  }
  return "written";
});

/**
 * A copy an earlier connect wrote over a secret that was there kept the readers of before, and the
 * worker it is for could not read it. One it can read is left alone, with whoever else was let in.
 */
const repairReaders = Effect.fnUntraced(function* repairReaders(next: Written) {
  const allowed = yield* (yield* TokenStore).readersOf(next.secret);
  if (
    Option.exists(allowed, (each) =>
      next.readers.some((reader) => !each.includes(reader))
    )
  ) {
    yield* readBy(next.secret, next.readers);
  }
});

/**
 * Write `value` as the copy for `key`: over what connect wrote there last (its fingerprint
 * record), and over a secret someone else keeps there, the same value or not, only when `replace`
 * (a person confirmed it for this name). A copy the declaration moved to another name is let go of
 * only once the new one is written and read back. Runs inside `oneChange`.
 */
export const put = Effect.fn("connect.declared.put")(function* put(
  service: Service,
  handover: Handover,
  record: AccountRecord | undefined,
  value: Redacted.Redacted,
  replace: boolean,
  reviewed?: Reviewed
) {
  const account = record?.account ?? "";
  const key = deliveryKey(service.id, account, perAccountCopy(handover));
  const stored = Option.getOrUndefined(yield* copies.get(key));
  const before = stored === undefined ? undefined : yield* settled(stored);
  const declaredName = nameFor(handover, account);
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
    yield* repairReaders(next);
    return "same";
  }
  // Someone else's, whatever it holds: only connect's own record of what it wrote makes a
  // secret connect's. Without the person's replace it is neither written, given other readers,
  // recorded as connect's, nor ever deleted.
  const kept = Option.isSome(ours)
    ? ours
    : yield* (yield* TokenStore).read(secret);
  if (Option.isNone(ours) && Option.isSome(kept) && !replace) {
    return "kept_elsewhere";
  }
  const copy = { key, service: service.id };
  const result = yield* writeOver(copy, before, next, value, kept);
  if (result === "written") {
    yield* keep(
      { ...next, ...decision, ...copy },
      Option.fromUndefinedOr(before),
      movedOurs
    );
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
        yield* copies.set(service.id, {
          ...(yield* valueFor(
            record,
            handover.secret,
            Option.getOrElse(readers, () => []),
            kept
          )),
          key: service.id,
          service: service.id,
        });
        return yield* put(service, handover, record, value, false);
      })
    );
  }
);
