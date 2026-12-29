// A missed check tells us nothing about the account. Keep its clock separate from checked_at.
import { Context, Predicate, Schema } from "effect";
import { HttpClientError } from "effect/http";

import type { AccountRecord } from "./accounts.ts";
import { readByOwner } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import type { Saying } from "./said-spec.ts";

// A check records the result itself. A renewal for an ordinary request records it here too.
export const CheckingAccount = Context.Reference<boolean>(
  "connect/CheckingAccount",
  {
    defaultValue: () => false,
  }
);

export const CheckRetry = Schema.Struct({
  attempts: Schema.Int,
  next: Schema.Finite,
  store: Schema.Boolean,
  early: Schema.Boolean,
});

/** Minutes from one scheduled round of checks to the next (index.ts). */
export const ROUND_MINUTES = 10;

export type Wake = "start" | "store" | "timer";

/** The longest pause a check is given before it is made again (PAID_WAITS' last). */
export const LONGEST_WAIT_MS = 6 * 3_600_000;

export const retryDue = (
  retry: typeof CheckRetry.Type,
  at: number,
  wake: Wake
) =>
  wake === "start" ||
  at >= retry.next ||
  // Longer than any wait it was given: the clock was set back since.
  retry.next - at > LONGEST_WAIT_MS ||
  (wake === "store" && retry.store && !retry.early);

export const missedRead = (failure: Saying) =>
  failure.id === "credentials.store-silent" ||
  failure.id === "oauth.store-silent" ||
  failure.id === "input-functions.store-silent";

/**
 * Minutes until a service that did not answer a check is asked again, by how often it did not: the
 * last one from then on.
 */
export type Waits = readonly [number, ...(readonly number[])];
export const SERVICE_WAITS: Waits = [1, 5, 15, 60];
/** The same for a key only its owner reads, which connect sends at most once an hour. */
export const OWNER_READ_WAITS: Waits = [60];

/** How long after a service's first no a second one counts: one can pass, a firewall's or a hiccup's. */
export const SECOND_NO_MS = 5 * 60_000;

/**
 * The least time between two unforced checks of an account whose key only its owner reads: any
 * worker that can change connect's settings sets check_every_hours, so it never sends that key
 * more often than this, whatever the setting says.
 */
export const OWNER_READ_FLOOR_HOURS = 1;

/** How long after a first no a second one counts: a key only its owner reads is sent once an hour. */
export const secondLookMs = (service: Pick<Service, "auth">) =>
  readByOwner(service) ? OWNER_READ_FLOOR_HOURS * 3_600_000 : SECOND_NO_MS;

/**
 * The first no a service said, where the one said now may follow it. One from later than now says
 * that the clock was set back since: a wait counted from it could last as long as that, so the one
 * said now is the first.
 */
export const firstNo = (
  before: AccountRecord["first_no"],
  at: number
): AccountRecord["first_no"] =>
  before !== undefined && Date.parse(before.at) <= at ? before : undefined;

/**
 * What a record keeps once a service refused an account or its key, and whether that counts. The two
 * are one row of noes: its time runs from the first of either, so a request refused with a 401 and a
 * check refused with a 403, in turn, do not start each other over. A no to the account counts once
 * the row is old enough. One to the key ends it, so it counts only as the second of its own kind:
 * `second` is when the next would.
 */
export const nextNo = (
  before: AccountRecord["first_no"],
  of: "account" | "credential",
  at: string,
  service: Pick<Service, "auth">
) => {
  const time = Date.parse(at);
  const known = firstNo(before, time);
  const row =
    known?.of === "account" || known?.of === "credential" ? known : { at, of };
  let first: NonNullable<AccountRecord["first_no"]> = row;
  let since = row.at;
  if (of === "credential" && row.of === "account") {
    const { key_at: refused } = row;
    since = refused !== undefined && Date.parse(refused) <= time ? refused : at;
    first = { ...row, key_at: since };
  }
  const second = Date.parse(since) + secondLookMs(service);
  return { counts: time >= second, first, second };
};

/** How soon an account shown as an error is asked about again, where asking is free. */
export const RED_AGAIN_MS = 60 * 60_000;
/** The same for a renewal refused in a way that names no error and is no 403: a mistake may pass. */
export const REFUSED_FOR_MS = 24 * 3_600_000;

/** Whether an answer's headers say only to come back later, or that no calls are left for now. */
export const limitsCallers = (
  headers: Readonly<Record<string, string | undefined>>
): boolean =>
  headers["retry-after"] !== undefined ||
  headers["x-ratelimit-remaining"] === "0";

/** The same for a check that costs something, and how often it is made again by itself: six calls in all. */
const PAID_WAITS: Waits = [1, 5, 15, 60, 360];
export const MOST_PAID_AGAIN = PAID_WAITS.length;

/**
 * What a record keeps of a check that cost something and was not answered, after `made` before it:
 * when it is made again, or nothing once it was made again often enough.
 */
export const paidMiss = (
  made: number,
  at: number
): Pick<AccountRecord, "check_retry" | "paid_checks"> => {
  const paid = made + 1;
  const minutes = PAID_WAITS[paid - 1];
  return minutes === undefined
    ? { paid_checks: paid }
    : {
        check_retry: {
          attempts: Math.min(paid, 5),
          early: true,
          next: at + minutes * 60_000,
          store: false,
        },
        paid_checks: paid,
      };
};

export const missedCheck = (
  record: AccountRecord,
  failure: Saying,
  at: number,
  wake: Wake,
  /** When to ask again a service that gave no usable answer; left out, at the next round. */
  waits?: Waits
): typeof CheckRetry.Type | undefined => {
  const store = missedRead(failure);
  const here = store || failure.id === "check.offline";
  if (!here && waits === undefined) {
    return;
  }
  const attempts = Math.min((record.check_retry?.attempts ?? 0) + 1, 5);
  if (!here && waits !== undefined) {
    const minutes = waits[Math.min(attempts, waits.length) - 1] ?? waits[0];
    return { attempts, early: true, next: at + minutes * 60_000, store };
  }
  return {
    attempts,
    // One early try per pause. A readable key beside a permanently unreadable one
    // must not turn every successful read into another round.
    early: wake === "store",
    next: at + Math.min(2 ** (attempts - 1), 15) * 60_000,
    store,
  };
};

const localCode = (error: Error) =>
  Predicate.hasProperty(error, "code") &&
  (error.code === "ENETDOWN" ||
    error.code === "ENETUNREACH" ||
    error.code === "EAI_AGAIN");

/**
 * Whether the OS error behind a failure is such a one: the HTTP client wraps fetch's error, which wraps
 * it. Of a group, one per address tried, each has to be.
 */
const isBehind = (
  failure: Error | { readonly _tag: string },
  is: (error: Error) => boolean
): boolean => {
  let error: unknown = failure;
  for (let depth = 0; depth < 4; depth += 1) {
    // Node reports the first address's code on the whole group.
    if (error instanceof AggregateError) {
      return (
        error.errors.length > 0 &&
        error.errors.every((part) => part instanceof Error && is(part))
      );
    }
    if (error instanceof Error && is(error)) {
      return true;
    }
    if (!Predicate.hasProperty(error, "cause")) {
      return false;
    }
    error = error.cause;
  }
  return false;
};

// A timeout, a refused connection or an unreadable response could be the provider. Keep its normal
// schedule.
export const offline = (failure: Error | { readonly _tag: string }): boolean =>
  isBehind(failure, localCode);

/** What Node was doing when it failed: looking up the address, or connecting to it. */
const BEFORE_SENDING = new Set(["connect", "getaddrinfo"]);
/** A connection that was never made, or not to who it should be: nothing is written before that. */
const NEVER_CONNECTED = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERR_SSL_WRONG_VERSION_NUMBER",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UND_ERR_CONNECT_TIMEOUT",
]);
/** A request the HTTP client could not even make. */
const NEVER_MADE = new Set(["EncodeError", "InvalidUrlError"]);

const cameBeforeSending = (error: Error) =>
  (Predicate.hasProperty(error, "syscall") &&
    Predicate.isString(error.syscall) &&
    BEFORE_SENDING.has(error.syscall)) ||
  (Predicate.hasProperty(error, "code") &&
    Predicate.isString(error.code) &&
    NEVER_CONNECTED.has(error.code));

/** A connection nobody took: refused, or no way to the address. Neither a time that ran out nor a reset. */
const NOT_TAKEN = new Set([
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETUNREACH",
]);

const foundNobody = (error: Error) =>
  Predicate.hasProperty(error, "syscall") &&
  (error.syscall === "getaddrinfo" ||
    (error.syscall === "connect" &&
      Predicate.hasProperty(error, "code") &&
      Predicate.isString(error.code) &&
      NOT_TAKEN.has(error.code)));

/**
 * Whether nobody took a request that failed: its address was not found, or nobody there took the
 * connection. Stricter than `neverLeft`, since a worker tells people by it that nothing was sent.
 */
export const reachedNobody = (
  failure: Error | { readonly _tag: string }
): boolean => isBehind(failure, foundNobody);

/**
 * Whether a request that failed surely never left: no address was found, or no connection came about.
 * False says nothing: it may have left. A time that ran out is such a case, since nobody knows when.
 */
export const neverLeft = (
  failure: Error | { readonly _tag: string }
): boolean =>
  (HttpClientError.isHttpClientError(failure) &&
    NEVER_MADE.has(failure.reason._tag)) ||
  isBehind(failure, cameBeforeSending);
