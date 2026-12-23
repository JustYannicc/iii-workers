// The last write of a sign-in that keeps an account (OAuth, a PIN, Amazon's device sign-in,
// AWS's, an import). Its grant is already in the token store, marked pending and as the account's.
// The record goes in by compare-and-set against the account the sign-in checked, naming the grant's
// write; then the grant is accepted, or, for a sign-in that lost, taken back: that write and
// nothing after it.
import { randomUUID } from "node:crypto";

import { Effect, Option, Schedule } from "effect";

import {
  accountIdOf,
  movedSince,
  needsSignIn,
  onOf,
  saveRenewal,
  saveSignIn,
  storedAccount,
} from "./accounts.ts";
import type { AccountRecord, Renewed } from "./accounts.ts";
import type { Service, ServiceUnavailable, SignInFailed } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import type { Written } from "./grant.ts";
import { boundClient, clientsOf, withClientBindings } from "./oauth-clients.ts";
import { say, suiteNameOf } from "./said.ts";

/** What is stored under an account's name, as Credentials.stored answers it. */
type Held = Option.Option<{
  readonly accountId: string | undefined;
  readonly generation: string | undefined;
  readonly pending: boolean;
}>;

/** Accepting, taking back and reading one write of a sign-in's grant (Credentials). */
export interface GrantWrites {
  readonly accept: (
    written: Written
  ) => Effect.Effect<boolean, ServiceUnavailable>;
  readonly discard: (
    written: Written
  ) => Effect.Effect<"discarded" | "replaced" | "gone", ServiceUnavailable>;
  readonly stored: (
    service: string,
    account: string
  ) => Effect.Effect<Held, ServiceUnavailable>;
}

/** What a sign-in's last write needs to know of the sign-in. */
export interface Finishing {
  /** Whether it signs `existing` in again. */
  readonly renew: boolean;
  /** The account as the sign-in checked it, read before its sign-in was stored. */
  readonly existing: AccountRecord | undefined;
  readonly service: Service;
  /**
   * The write that stored its grant; none when the store held a grant another account's sign-in
   * wrote since this one checked, which it did not write over.
   */
  readonly written: Written | undefined;
  readonly grants: GrantWrites;
  /** How its failure is kinded where it fails because the account changed. */
  readonly lostAs: SignInFailed["kind"];
  /**
   * For a renewal: the services it renewed, and any it turns off. Without it, the services the
   * record has on and those the account had on when it was read.
   */
  readonly renewed?: Renewed;
}

/**
 * The account id a sign-in starts on: the account's under the name then (given one first when it
 * has none, accountIdOf), or none for a new account.
 */
export const accountStartedOn = Effect.fnUntraced(function* accountStartedOn(
  service: string,
  account: string
) {
  const existing = yield* storedAccount({ account, service });
  return Option.isNone(existing)
    ? undefined
    : yield* accountIdOf(existing.value);
});

/**
 * Whether the account under the name is no longer the one a sign-in started on: removed, or
 * removed and made again (another id), however alike, so a person's consent for one account never
 * signs in another.
 */
export const changedSince = (
  startedOn: string | undefined,
  existing: AccountRecord | undefined
) =>
  // One that started on no account finds one made meanwhile: not the one it started on either.
  startedOn === undefined
    ? existing !== undefined
    : existing?.account_id !== startedOn;

/**
 * The account another sign-in of the same person made while this one waited, if that is all that
 * changed: this one began on no account, and the one there now is connected, theirs, at the same
 * address, and has all this one would have made and nothing the person left out in it. The person
 * is connected then, whichever finished first, and this one's sign-in is not kept.
 */
export const madeMeanwhile = (
  sought: {
    /** The account id it began on (accountStartedOn). */
    readonly startedOn: string | undefined;
    /** What it would turn on. */
    readonly on: readonly Service[];
    readonly leftOut?: readonly string[] | undefined;
    /** What it was granted for those. */
    readonly scopes?: readonly string[];
    readonly site?: string | undefined;
  },
  existing: AccountRecord | undefined,
  isPerson: (record: AccountRecord) => boolean
): AccountRecord | undefined => {
  if (
    sought.startedOn !== undefined ||
    existing?.status !== "connected" ||
    existing.site !== sought.site ||
    !isPerson(existing)
  ) {
    return undefined;
  }
  const has = onOf(existing);
  const hasAll =
    sought.on.every(
      (service) =>
        Object.hasOwn(has, service.id) &&
        movedSince(service, existing).length === 0
    ) &&
    (sought.scopes ?? []).every((scope) => existing.scopes.includes(scope));
  const hasLeftOut = (sought.leftOut ?? []).some((id) =>
    Object.hasOwn(has, id)
  );
  return hasAll && !hasLeftOut ? existing : undefined;
};

/** Asked again a little later when the store did not answer. */
const again = { schedule: Schedule.exponential("200 millis"), times: 2 };

/**
 * Whether an account's own grant is no longer what is stored under its name: nothing is, a grant
 * written for another account is, or one of another write than the account was saved with.
 */
export const orphaned = (current: AccountRecord, held: Held): boolean => {
  if (Option.isNone(held)) {
    return true;
  }
  const { accountId, generation, pending } = held.value;
  return (
    (accountId !== undefined &&
      current.account_id !== undefined &&
      accountId !== current.account_id) ||
    // Another write than the account was saved with; one still pending is never the account's
    // own unless the record names it, records from before generations included.
    (current.grant_generation === undefined
      ? pending
      : generation !== current.grant_generation)
  );
};

/**
 * Mark the account under the record's name as needing a sign-in, only while its own grant is no
 * longer the one stored: an account another sign-in connected since keeps working. A store that
 * cannot say marks it, since nothing shows its grant is still there.
 */
export const markIfOrphaned = Effect.fnUntraced(function* markIfOrphaned(
  stored: GrantWrites["stored"],
  serviceName: string,
  record: AccountRecord,
  reason: ReturnType<typeof say>
) {
  const held = yield* stored(record.service, record.account).pipe(
    Effect.option
  );
  yield* needsSignIn(record, serviceName, reason, undefined, (current) =>
    Option.match(held, {
      onNone: () => true,
      onSome: (found) => orphaned(current, found),
    })
  );
});

/** The phrase a sign-in that lost to a change of its account says. */
const lostWords = (finishing: Finishing) =>
  say(finishing.renew ? "sign-in.renewal-lost" : "sign-in.account-changed", {
    suite: suiteNameOf(finishing.service),
  });

/** Whether the record went in, did not, or cannot be told (a state call failed). */
const recordWrite = Effect.fnUntraced(function* recordWrite(
  finishing: Finishing,
  record: AccountRecord & { readonly account_id: string }
) {
  const { existing } = finishing;
  if (
    record.client_ref !== undefined &&
    boundClient(yield* clientsOf(record.service), record)._tag !== "client"
  ) {
    return "lost" as const;
  }
  if (!finishing.renew) {
    return (yield* saveSignIn(record, existing))
      ? ("saved" as const)
      : ("lost" as const);
  }
  // By default what it renews is all the account had on when it was read: what the record keeps on
  // stays, the rest goes off.
  const renewed = finishing.renewed ?? {
    services: [
      ...new Set([
        ...Object.keys(onOf(record)),
        ...Object.keys(existing === undefined ? {} : onOf(existing)),
      ]),
    ],
  };
  return existing !== undefined &&
    (yield* saveRenewal(record, existing, renewed))
    ? ("saved" as const)
    : ("lost" as const);
});

/**
 * A sign-in that lost to a removal, the account made again or changed: its grant is taken back,
 * and the account under the name, if its own grant is gone with it, says it needs a sign-in. A
 * grant that could not be taken back is said so; it stays pending, which nothing makes or revives
 * an account from, until connect's sweep takes it back.
 */
const lostSignIn = Effect.fnUntraced(function* lostSignIn(
  finishing: Finishing,
  written: Written,
  record: AccountRecord
) {
  yield* Effect.logWarning(
    "a sign-in lost to a change of its account meanwhile: its grant is taken back"
  );
  const taken = yield* finishing.grants
    .discard(written)
    .pipe(Effect.retry(again), Effect.result);
  const now = yield* storedAccount(record);
  if (Option.isSome(now)) {
    yield* markIfOrphaned(
      finishing.grants.stored,
      finishing.service.name,
      now.value,
      lostWords(finishing)
    );
  }
  if (taken._tag === "Failure") {
    yield* Effect.logError(
      "a refused sign-in's grant could not be taken back yet: it stays pending until the sweep"
    );
    return yield* signInFailed(
      "store",
      say("sign-in.renewal-lost-kept", {
        suite: suiteNameOf(finishing.service),
      })
    );
  }
  return yield* signInFailed(finishing.lostAs, lostWords(finishing));
});

/**
 * Write a finished sign-in's record and settle its grant. The record names its grant's write, and
 * goes in by compare-and-set against the account the sign-in checked: a renewal only while it is
 * still that account with all it renews on (saveRenewal), any other sign-in only while there is
 * still none or it is still that account (saveSignIn). A saved record's grant is accepted; a lost
 * sign-in's is taken back (lostSignIn). A state call that fails says nothing of whether the record
 * went in: the grant stays pending and the sign-in fails, until connect's sweep settles it
 * (check.ts).
 */
export const keepSignIn = Effect.fnUntraced(function* keepSignIn(
  finishing: Finishing,
  record: AccountRecord
) {
  const { written } = finishing;
  // Another account's grant was under the name, and was left as it was: one still finishing
  // (pending), or one whose account was there.
  if (written === undefined) {
    const held = yield* finishing.grants
      .stored(record.service, record.account)
      .pipe(Effect.option, Effect.map(Option.flatten));
    return yield* signInFailed(
      finishing.lostAs,
      Option.exists(held, ({ pending }) => pending)
        ? say("sign-in.finishing", { suite: suiteNameOf(finishing.service) })
        : lostWords(finishing)
    );
  }
  const kept = {
    ...record,
    account_id: record.account_id ?? randomUUID(),
    grant_generation: written.generation,
  };
  const write = recordWrite(finishing, kept);
  const outcome = yield* (
    record.client_ref === undefined ? write : withClientBindings(write)
  ).pipe(
    Effect.catchDefect((defect) =>
      Effect.logError(
        "a sign-in's account could not be written: its grant stays pending",
        defect
      ).pipe(Effect.as("unknown" as const))
    )
  );
  if (outcome === "unknown") {
    return yield* signInFailed("store", say("sign-in.not-saved"));
  }
  if (outcome === "lost") {
    return yield* lostSignIn(finishing, written, kept);
  }
  // Accepted now, or by the sweep when the store does not answer: the account works either way.
  const accepted = yield* finishing.grants
    .accept(written)
    .pipe(Effect.retry(again), Effect.result);
  if (accepted._tag === "Failure") {
    yield* Effect.logWarning(
      "a sign-in's grant stays pending until the sweep: the token store did not answer"
    );
    return;
  }
  if (accepted.success) {
    return;
  }
  // Its grant was replaced after the account was saved: by a newer sign-in of the same account,
  // which stands, or by another's, which leaves this account without its own.
  const held = yield* finishing.grants
    .stored(written.service, written.account)
    .pipe(Effect.option, Effect.map(Option.flatten));
  if (Option.isSome(held) && held.value.accountId === kept.account_id) {
    return;
  }
  yield* markIfOrphaned(
    finishing.grants.stored,
    finishing.service.name,
    kept,
    lostWords(finishing)
  );
  return yield* signInFailed("store", say("sign-in.not-saved"));
});
