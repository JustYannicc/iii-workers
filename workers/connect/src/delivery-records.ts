// What a person allowed to be handed over, and the secret it is handed over in. A secret and the
// record of it change together, one delivery at a time: a check, an Allow and a removal may meet,
// and a secret whose record another one of them wrote or forgot in between would stay readable for
// good, or go with nobody knowing. One connect runs at a time, so a lock in memory is enough; it is
// held for a few calls to state and the secret store, never while a token is asked of a service.
//
// The account is looked at again under the lock, and the deliveries are listed under it. A removal
// takes the account's record first and lists after: it finds what was written while the account was
// still there, and nothing is written once it is not.
import { Effect, Option, Schema, Semaphore, Struct } from "effect";
import type { Redacted } from "effect";

import { now, sameAccount, storedAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { grantOf } from "./declared-copy-records.ts";
import { sameTarget, TargetSchema } from "./delivery-rules.ts";
import type { Target } from "./delivery-rules.ts";
import { fingerprintOf, holdsOurs } from "./delivery-secrets.ts";
import { collection } from "./records.ts";
import { secretRef, TokenStore } from "./token-store.ts";

/** A delivery a person allowed, and a fingerprint of what connect last wrote there. */
const Allowed = Schema.Struct({
  ...TargetSchema.fields,
  bindings: Schema.Array(Schema.String),
  confirmed_at: Schema.String,
  key: Schema.String,
  service: Schema.String,
  written: Schema.String,
  /** When connect last wrote it. Missing on a delivery from before connect recorded it. */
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
});
export type AllowedDelivery = typeof Allowed.Type;

/** Allowed deliveries, by service, and by account when one per account. */
export const deliveries = collection("connect.deliveries", Allowed);

const lock = Semaphore.makeUnsafe(1);

/** Alone, and to its end once it began: whoever asked may be gone by then, with half of it done. */
const oneAtATime = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Semaphore.withPermits(lock, 1)(Effect.uninterruptible(effect));

/** Every delivery there is, once none is being written: a removal misses none that way. */
export const listDeliveries = oneAtATime(deliveries.list);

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

/** Delete the secret connect made, if it still holds what connect wrote. */
const dropSecret = Effect.fnUntraced(function* dropSecret(
  kept: AllowedDelivery
) {
  if (Option.isSome(yield* holdsOurs(kept))) {
    yield* (yield* TokenStore).remove(kept.secret);
  }
});

/** Forget a delivery and leave its secret, unless the person allowed another under its key since. */
export const forgetDelivery = Effect.fn("connect.forgetDelivery")(
  function* forgetDelivery(allowed: AllowedDelivery) {
    if (Option.isSome(yield* stillKept(allowed))) {
      yield* deliveries.remove(allowed.key);
    }
  },
  oneAtATime
);

/** Delete the secret connect made, and forget the delivery, unless it is of another Allow by now. */
export const takeBack = Effect.fn("connect.takeBack")(function* takeBack(
  allowed: AllowedDelivery
) {
  const kept = yield* stillKept(allowed);
  if (Option.isNone(kept)) {
    return;
  }
  yield* dropSecret(kept.value);
  yield* deliveries.remove(allowed.key);
  yield* Effect.logInfo(
    `delivery taken back: ${allowed.service} from ${allowed.worker}`
  );
}, oneAtATime);

const isIntact = Effect.fnUntraced(function* isIntact(
  already: Option.Option<AllowedDelivery>,
  shown: Target,
  record: AccountRecord
) {
  return (
    Option.isSome(already) &&
    sameTarget(already.value, shown) &&
    already.value.account_id === record.account_id &&
    Option.isSome(yield* holdsOurs(already.value))
  );
});

/** Whether this very thing is allowed for this account already, its secret still what connect wrote. */
export const isInPlace = Effect.fn("connect.isInPlace")(function* isInPlace(
  key: string,
  shown: Target,
  record: AccountRecord
) {
  return yield* isIntact(yield* deliveries.get(key), shown, record);
}, oneAtATime);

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

/**
 * Hands over an account's token as a person just allowed it, and keeps the record of it. Over the
 * secret connect made for this delivery before, if it still holds what connect wrote; else only a
 * new one. Some(reason) when it is not handed over.
 */
export const handOver = Effect.fn("connect.handOver")(function* handOver(
  service: Service,
  allowed: Omit<
    AllowedDelivery,
    "account_id" | "grant" | "written" | "written_at"
  >,
  record: AccountRecord,
  token: Redacted.Redacted
) {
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
  const current =
    Option.isSome(already) && already.value.secret === allowed.secret
      ? yield* holdsOurs(already.value)
      : Option.none<Redacted.Redacted>();
  const made = yield* (yield* TokenStore).write(
    allowed.secret,
    token,
    current,
    [allowed.worker]
  );
  if (!made) {
    return Option.some(
      `${secretRef(allowed.secret)} exists already and is not one connect made: choose another name for it.`
    );
  }
  // The new record first: a failure after it leaves an old secret to delete, never a new one
  // nobody keeps.
  yield* deliveries.set(allowed.key, {
    ...allowed,
    ...Struct.pick(record, ["account_id"]),
    grant: grantOf(record),
    written: yield* fingerprintOf(token),
    written_at: yield* now,
  });
  if (Option.isSome(already) && already.value.secret !== allowed.secret) {
    yield* dropSecret(already.value);
  }
  yield* Effect.logInfo(
    `delivery allowed: ${allowed.service} (${allowed.account}) to ${allowed.worker} as ${allowed.secret}`
  );
  return Option.none<string>();
}, oneAtATime);

/**
 * Writes an account's current token into the secret of a delivery that is still allowed. Only over
 * what connect wrote last: a secret gone, or written by someone else, is left alone.
 */
export const keepCurrent = Effect.fn("connect.keepCurrent")(
  function* keepCurrent(
    allowed: AllowedDelivery,
    record: AccountRecord,
    token: Redacted.Redacted
  ) {
    const still = yield* stillKept(allowed);
    // Gone or another's since its token was asked for: its removal, or the next check, takes it back.
    // Written meanwhile: by who asked later, so what is there may be newer than this token.
    if (
      Option.isNone(still) ||
      still.value.written !== allowed.written ||
      !(yield* isThere(record))
    ) {
      return;
    }
    // One allowed before connect kept whose account it was is held to this one from now on.
    const kept = { ...still.value, ...Struct.pick(record, ["account_id"]) };
    const current = yield* holdsOurs(kept);
    const written = yield* fingerprintOf(token);
    const isNew =
      Option.isSome(current) &&
      kept.written !== written &&
      (yield* (yield* TokenStore).write(kept.secret, token, current, [
        kept.worker,
      ]));
    // One from before connect recorded when it wrote: known to be there from now on.
    const seen =
      Option.isSome(current) &&
      kept.written === written &&
      kept.written_at === undefined;
    if (isNew || seen || kept.account_id !== still.value.account_id) {
      yield* deliveries.set(
        kept.key,
        isNew || seen ? { ...kept, written, written_at: yield* now } : kept
      );
    }
    if (isNew) {
      yield* Effect.logInfo(
        `delivered ${kept.suite} (${kept.account}) to ${kept.worker} as ${kept.secret}`
      );
    }
  },
  oneAtATime
);
