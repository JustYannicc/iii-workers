// What a person allowed to be handed over, and the secret it is handed over in. The record of a
// delivery names every value connect may have in the secret store for it, one it is about to write
// included: whenever connect stops, or a call fails, what is there is still known as connect's and
// is deleted or written over like any other.
//
// A secret and its record change together, one change of a delivery at a time: a check, an Allow and
// a removal may meet, and a secret whose record another one of them wrote or forgot in between would
// stay readable for good, or go with nobody knowing. One connect runs at a time, so a lock in memory
// is enough. It is each delivery's own, held for a few calls to state and the secret store and never
// while a token is asked of a service: one that hangs keeps no other waiting.
//
// A removal takes the account's record first and lists the deliveries after. An Allow writes its
// record first and looks at the account again last: one of the two sees the other.
import { Effect, Option, Schema, Semaphore, Struct } from "effect";
import type { Redacted } from "effect";

import { now, sameAccount, services, storedAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import {
  copies,
  grantOf,
  sameReaders,
  valuesOf as copyValuesOf,
} from "./declared-copy-records.ts";
import { sameTarget, TargetSchema } from "./delivery-rules.ts";
import type { Target } from "./delivery-rules.ts";
import {
  dropSecrets,
  fingerprintOf,
  oursAt,
  WrittenSchema,
} from "./delivery-secrets.ts";
import type { WrittenValue } from "./delivery-secrets.ts";
import { collection } from "./records.ts";
import { secretRef, TokenStore } from "./token-store.ts";
import { beforeUse } from "./token-use.ts";

/** A delivery a person allowed, and a fingerprint of what connect last wrote there. */
const Allowed = Schema.Struct({
  ...TargetSchema.fields,
  bindings: Schema.Array(Schema.String),
  confirmed_at: Schema.String,
  key: Schema.String,
  service: Schema.String,
  written: Schema.String,
  /**
   * When connect last wrote it, once it was there. Missing on a delivery from before connect recorded
   * it, and on one that is being written.
   */
  written_at: Schema.optionalKey(Schema.String),
  /**
   * The id of the account the person allowed it for (account_id), as it was on the Allow page: an
   * account removed and made again under the same name is not the one allowed. Missing on a
   * delivery allowed before connect recorded it.
   */
  account_id: Schema.optionalKey(Schema.String),
  /**
   * Which credential the account held when the person allowed it (grantOf): one signed in, renewed
   * or linked again since is not the one allowed, for a declared id. Missing on a delivery allowed
   * before connect recorded it.
   */
  grant: Schema.optionalKey(Schema.String),
  /**
   * An Allow that was being carried out: nobody was told yes. It counts as no Allow, and is taken
   * back at the next check when it stays so.
   */
  unfinished: Schema.optionalKey(Schema.Literal(true)),
  /** What else connect may have in the secret store for it: from before, or about to be written. */
  others: Schema.optionalKey(Schema.Array(WrittenSchema)),
});
export type AllowedDelivery = typeof Allowed.Type;

/** Allowed deliveries, by service, and by account when one per account. */
export const deliveries = collection("connect.deliveries", Allowed);

const locks = new Map<string, Semaphore.Semaphore>();
const lockOf = (key: string) => {
  const lock = locks.get(key) ?? Semaphore.makeUnsafe(1);
  locks.set(key, lock);
  return lock;
};

/**
 * Alone among the changes of one delivery, and to its end once it began: whoever asked may be gone
 * by then, with half of it done.
 */
const oneAtATime =
  (key: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() =>
      Semaphore.withPermits(lockOf(key), 1)(Effect.uninterruptible(effect))
    );

/**
 * Alone among the Allows that would make a secret of this name, two services' for one: what was
 * looked at there is still so when it is written. Always inside a delivery's lock, never around it.
 */
const makingSecret = (name: string) => {
  const key = `secret ${name}`;
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => Semaphore.withPermits(lockOf(key), 1)(effect));
};

/**
 * Whether an account's name leads to another one by now than the one allowed: by its id, or for a
 * delivery from before connect kept that, one connected after the Allow.
 */
export const isAnother = (
  found: Option.Option<AccountRecord>,
  allowed: Pick<AllowedDelivery, "account_id" | "confirmed_at">
): boolean =>
  Option.isSome(found) &&
  (allowed.account_id === undefined
    ? Date.parse(found.value.connected_at) > Date.parse(allowed.confirmed_at)
    : found.value.account_id !== allowed.account_id);

/** The delivery as it is kept now, while it is still of the Allow that was read. */
const stillKept = (read: AllowedDelivery) =>
  deliveries
    .get(read.key)
    .pipe(
      Effect.map(
        Option.filter(
          (kept) =>
            kept.confirmed_at === read.confirmed_at &&
            kept.account_id === read.account_id
        )
      )
    );

/** Whether the account is still the one stored under its name. */
export const isThere = (record: AccountRecord) =>
  storedAccount(record).pipe(
    Effect.map(Option.exists((stored) => sameAccount(stored, record)))
  );

/** Every value of connect's a delivery's record names. */
export const valuesOf = ({
  others = [],
  secret,
  worker,
  written,
}: AllowedDelivery): readonly WrittenValue[] => [
  { secret, worker, written },
  ...others,
];

/** Whether an Allow that was cut off was to be written over a secret connect had there already. */
const isOver = ({ others = [], secret }: AllowedDelivery) =>
  others.some((value) => value.secret === secret);

/** Whether a value is what another delivery has, or was about to have, in the secret it is for. */
const isOf = (
  each: AllowedDelivery,
  value: WrittenValue,
  readers: readonly string[]
) => {
  const isNamed =
    each.secret === value.secret &&
    valuesOf(each).some(
      ({ secret, written }) =>
        secret === value.secret && written === value.written
    );
  if (!isNamed) {
    return false;
  }
  if (each.unfinished === true) {
    return isOver(each) || sameReaders(readers, [each.worker]);
  }
  // Two workers' secrets of one value and one name: it is the one's who reads it.
  return each.worker === value.worker || !sameReaders(readers, [value.worker]);
};

/**
 * Which of the values a delivery's record names are connect's for it, and there. What the secret of a
 * finished one holds is, and so is what one was to write over it. Any other may be gone, or never
 * have come, with the name in use again since for the very same value: another delivery's, a copy's,
 * or somebody's own. So it counts only while it is read by the worker it was made for, and nothing
 * else of connect's has it. Of two Allows that were both cut off, the first by key has it.
 */
const ownAmong = Effect.fnUntraced(function* ownAmong(
  kept: AllowedDelivery,
  values: readonly WrittenValue[]
) {
  const store = yield* TokenStore;
  const own: WrittenValue[] = [];
  for (const value of values) {
    const isMain = value.secret === kept.secret;
    if (isMain && (kept.unfinished !== true || isOver(kept))) {
      own.push(value);
      continue;
    }
    // Before the records: whoever wrote there since had named it in its record first.
    const readers = Option.getOrElse(
      yield* store.readersOf(value.secret),
      (): readonly string[] => []
    );
    const isItsReaders = isMain
      ? sameReaders(readers, [value.worker])
      : readers.includes(value.worker);
    if (!isItsReaders) {
      continue;
    }
    const isElsewhere =
      (yield* deliveries.list).some(
        (each) =>
          each.key !== kept.key &&
          isOf(each, value, readers) &&
          (!isMain ||
            each.unfinished !== true ||
            isOver(each) ||
            each.key < kept.key)
      ) ||
      (yield* copies.list).some((copy) =>
        copyValuesOf(copy).some(
          ({ secret, written }) =>
            secret === value.secret && written === value.written
        )
      );
    if (!isElsewhere) {
      own.push(value);
    }
  }
  return own;
});

/** Delete these values of a delivery, those that are connect's for it. */
const dropOwn = Effect.fnUntraced(function* dropOwn(
  kept: AllowedDelivery,
  values: readonly WrittenValue[]
) {
  yield* dropSecrets(yield* ownAmong(kept, values));
});

/**
 * Keeps a delivery whose secret now holds what `next` says, and lets go of what connect wrote for it
 * under another name before: named by the record until it is deleted, which the next check tries
 * again when the store does not do it now.
 */
const settle = Effect.fnUntraced(function* settle(
  { others: _others, unfinished: _unfinished, ...next }: AllowedDelivery,
  before: readonly WrittenValue[]
) {
  const elsewhere = before.filter(({ secret }) => secret !== next.secret);
  if (elsewhere.length > 0) {
    yield* deliveries.set(next.key, { ...next, others: elsewhere });
    const isGone = yield* dropOwn(next, elsewhere).pipe(
      Effect.as(true),
      Effect.catchTag("TokenStoreFailed", (failure) =>
        Effect.logWarning(
          `what ${next.service} was delivered as before is not deleted yet`,
          failure
        ).pipe(Effect.as(false))
      )
    );
    if (!isGone) {
      return;
    }
  }
  yield* deliveries.set(next.key, next);
});

/**
 * Passes a delivery on to who keeps its secret from now on, as it is kept now, and forgets it here;
 * nothing when the person allowed another under its key since. What it left under another name is
 * deleted: nobody would know of it any more.
 */
export const passOn = Effect.fn("connect.passOn")(function* passOn<A, E, R>(
  allowed: AllowedDelivery,
  to: (kept: AllowedDelivery) => Effect.Effect<A, E, R>
) {
  yield* Effect.gen(function* passing() {
    const kept = yield* stillKept(allowed);
    if (Option.isSome(kept)) {
      yield* to(kept.value);
      const { others = [], secret } = kept.value;
      yield* dropOwn(
        kept.value,
        others.filter((value) => value.secret !== secret)
      );
      yield* deliveries.remove(allowed.key);
    }
  }).pipe(oneAtATime(allowed.key));
});

/** Forget a delivery and leave its secret, unless the person allowed another under its key since. */
export const forgetDelivery = (allowed: AllowedDelivery) =>
  passOn(allowed, () => Effect.void);

/**
 * Delete the secret connect made, and forget the delivery, unless it is of another Allow by now. One
 * read while its Allow was being carried out stays when that came to its end since, unless `anyway`.
 */
export const takeBack = Effect.fn("connect.takeBack")(function* takeBack(
  allowed: AllowedDelivery,
  anyway?: boolean
) {
  yield* Effect.gen(function* takingBack() {
    const kept = yield* stillKept(allowed);
    if (
      Option.isNone(kept) ||
      (allowed.unfinished === true &&
        kept.value.unfinished !== true &&
        anyway !== true)
    ) {
      return;
    }
    yield* dropOwn(kept.value, valuesOf(kept.value));
    yield* deliveries.remove(allowed.key);
    yield* Effect.logInfo(
      `delivery taken back: ${allowed.service} from ${allowed.worker}`
    );
  }).pipe(makingSecret(allowed.secret), oneAtATime(allowed.key));
});

const isIntact = Effect.fnUntraced(function* isIntact(
  already: Option.Option<AllowedDelivery>,
  shown: Target,
  record: AccountRecord
) {
  return (
    Option.isSome(already) &&
    already.value.unfinished !== true &&
    sameTarget(already.value, shown) &&
    already.value.account_id === record.account_id &&
    Option.isSome(yield* oursAt(valuesOf(already.value), shown.secret))
  );
});

/** Whether this very thing is allowed for this account already, its secret still what connect wrote. */
export const isInPlace = Effect.fn("connect.isInPlace")(function* isInPlace(
  key: string,
  shown: Target,
  record: AccountRecord
) {
  return yield* deliveries.get(key).pipe(
    Effect.flatMap((already) => isIntact(already, shown, record)),
    oneAtATime(key)
  );
});

/**
 * The delivery with the value its secret holds, for who takes it over: a write that was cut off may
 * have reached the store. None when the secret holds nothing of connect's.
 */
export const asHeld = Effect.fn("connect.asHeld")(function* asHeld(
  kept: AllowedDelivery
) {
  const held = yield* oursAt(valuesOf(kept), kept.secret);
  if (Option.isNone(held)) {
    return Option.none<AllowedDelivery>();
  }
  const written = yield* fingerprintOf(held.value);
  return Option.some<AllowedDelivery>(
    written === kept.written
      ? kept
      : { ...kept, written, written_at: yield* now }
  );
});

/**
 * Why a delivery already made for this key cannot become `shown`, if it cannot: another suite's
 * sign-in, or the same secret for another worker.
 */
const whyNotOver = (
  service: Service,
  already: Option.Option<AllowedDelivery>,
  shown: Target
): Option.Option<string> => {
  if (Option.isNone(already)) {
    return Option.none();
  }
  // A delivery is of one suite's sign-in: a service moved to another suite starts over, after the
  // one made is taken back, never by writing another suite's token where this one went.
  if (already.value.suite !== shown.suite) {
    return Option.some(
      `${service.name}'s ${already.value.suite} sign-in is handed to ${already.value.worker} already; it is taken back at the next check, and can be allowed again after.`
    );
  }
  // Its readers are fixed when a secret is made: another worker needs a secret of its own.
  return already.value.secret === shown.secret &&
    already.value.worker !== shown.worker
    ? Option.some(
        `${secretRef(shown.secret)} is read by ${already.value.worker}; give ${shown.worker} a secret of its own.`
      )
    : Option.none();
};

/** The answer when the account the page showed is not the one under its name any more. */
export const accountGone = (service: Service) =>
  Option.some(
    `Nothing was handed over: the ${service.name} account this page showed was removed or replaced. Open the delivery link again to see whose it is now, and allow it there.`
  );

/** The answer when a secret of that name is there and somebody else's. */
const notOurs = (name: string) =>
  Option.some(
    `${secretRef(name)} exists already and is not one connect made: choose another name for it.`
  );

/**
 * Hands over an account's token as a person just allowed it, and keeps the record of it. Over the
 * secret this delivery has now, if it still holds what connect wrote; else only a new one. One
 * connect left under that name before is deleted first, since a secret keeps the readers it was made
 * with, who may be others. Some(reason) when it is not handed over.
 */
export const handOver = Effect.fn("connect.handOver")(function* handOver(
  service: Service,
  allowed: Omit<
    AllowedDelivery,
    "account_id" | "grant" | "others" | "unfinished" | "written" | "written_at"
  >,
  record: AccountRecord,
  token: Redacted.Redacted
) {
  return yield* Effect.gen(function* handingOver() {
    if (!(yield* isThere(record))) {
      return accountGone(service);
    }
    const already = yield* deliveries.get(allowed.key);
    // The same question answered twice at once: the other answer did it.
    if (yield* isIntact(already, allowed, record)) {
      return Option.none<string>();
    }
    const over = whyNotOver(service, already, allowed);
    if (Option.isSome(over)) {
      return over;
    }
    const own = Option.isSome(already)
      ? yield* ownAmong(already.value, valuesOf(already.value))
      : [];
    const isSame =
      Option.isSome(already) && already.value.secret === allowed.secret;
    if (!isSame) {
      yield* dropSecrets(own.filter(({ secret }) => secret === allowed.secret));
    }
    const store = yield* TokenStore;
    const current = isSame
      ? yield* oursAt(own, allowed.secret)
      : Option.none<Redacted.Redacted>();
    // Looked at before the record names it: what is somebody else's must never count as connect's,
    // whatever fails after.
    if (
      Option.isNone(current) &&
      (yield* store.access(allowed.secret)) !== "absent"
    ) {
      return notOurs(allowed.secret);
    }
    // Where the name is free now, nothing from before is there any more.
    const before = Option.isSome(current)
      ? own
      : own.filter(({ secret }) => secret !== allowed.secret);
    const next: AllowedDelivery = {
      ...allowed,
      ...Struct.pick(record, ["account_id"]),
      grant: grantOf(record),
      written: yield* fingerprintOf(token),
    };
    yield* deliveries.set(next.key, {
      ...next,
      others: before,
      unfinished: true,
    });
    yield* beforeUse(record);
    const made = yield* store.write(next.secret, token, current, [next.worker]);
    if (!made) {
      // Someone else's write came first, so nothing of this one is there.
      yield* Option.isSome(already)
        ? deliveries.set(next.key, already.value)
        : deliveries.remove(next.key);
      return notOurs(next.secret);
    }
    yield* settle({ ...next, written_at: yield* now }, before);
    const isAccountThere = yield* isThere(record);
    if (
      !isAccountThere ||
      Option.isNone(yield* services.get(allowed.service))
    ) {
      // With what it could not let go of: named by the record until all of it is deleted.
      const kept = yield* deliveries.get(next.key);
      const left = Option.getOrElse(kept, () => next);
      yield* dropOwn(left, valuesOf(left));
      yield* deliveries.remove(next.key);
      return isAccountThere
        ? Option.some(
            "Nothing was handed over: that service is not here any more."
          )
        : accountGone(service);
    }
    yield* Effect.logInfo(
      `delivery allowed: ${next.service} (${next.account}) to ${next.worker} as ${next.secret}`
    );
    return Option.none<string>();
  }).pipe(makingSecret(allowed.secret), oneAtATime(allowed.key));
});

const sameValues = (a: AllowedDelivery, b: AllowedDelivery) =>
  JSON.stringify(valuesOf(a)) === JSON.stringify(valuesOf(b));

/**
 * Writes an account's current token into the secret of a delivery that is still allowed. Only over
 * what connect wrote last: a secret gone, or written by someone else, is left alone. Written since it
 * was read, nothing is: what is there may be newer than this token. That delivery is answered as it
 * is now, for a token asked for after.
 */
export const keepCurrent = Effect.fn("connect.keepCurrent")(
  function* keepCurrent(
    allowed: AllowedDelivery,
    record: AccountRecord,
    token: Redacted.Redacted
  ) {
    const done = Option.none<AllowedDelivery>();
    return yield* Effect.gen(function* keeping() {
      const still = yield* stillKept(allowed);
      // Gone or another's since its token was asked for: its removal, or the next check, takes it
      // back.
      if (Option.isNone(still) || !(yield* isThere(record))) {
        return done;
      }
      if (!sameValues(still.value, allowed)) {
        return still;
      }
      // One allowed before connect kept whose account it was is held to this one from now on.
      const kept = { ...still.value, ...Struct.pick(record, ["account_id"]) };
      const values = valuesOf(kept);
      const current = yield* oursAt(values, kept.secret);
      const held = Option.isSome(current)
        ? yield* fingerprintOf(current.value)
        : kept.written;
      const written = yield* fingerprintOf(token);
      if (Option.isNone(current) || held === written) {
        // One from before connect recorded when it wrote, or one a write that was cut off did reach:
        // known to be there from now on.
        const isSeen =
          Option.isSome(current) &&
          (held !== kept.written || kept.written_at === undefined);
        if (
          isSeen ||
          values.length > 1 ||
          kept.account_id !== still.value.account_id
        ) {
          const there = { ...kept, written: held };
          yield* settle(
            isSeen ? { ...there, written_at: yield* now } : there,
            values
          );
        }
        return done;
      }
      // As the store has it, so that a write that fails again and again adds nothing each time. When
      // a write that was cut off reached it is not known: never the time of the value before.
      const { written_at: _before, ...undated } = kept;
      yield* deliveries.set(kept.key, {
        ...(held === kept.written ? kept : undated),
        others: [
          ...values.filter(({ secret }) => secret !== kept.secret),
          { secret: kept.secret, worker: kept.worker, written },
        ],
        written: held,
      });
      yield* beforeUse(record);
      const made = yield* (yield* TokenStore).write(
        kept.secret,
        token,
        current,
        [kept.worker]
      );
      if (!made) {
        yield* deliveries.set(kept.key, kept);
        return done;
      }
      yield* settle({ ...kept, written, written_at: yield* now }, values);
      yield* Effect.logInfo(
        `delivered ${kept.suite} (${kept.account}) to ${kept.worker} as ${kept.secret}`
      );
      return done;
    }).pipe(oneAtATime(allowed.key));
  }
);
