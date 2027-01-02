/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What web-sessions keeps in iii's `state`: each account's state with the vault references it
// may sign in with. No secret is kept here, and nothing that decides where a session goes or
// where a password is typed (that is the registry's, registry.ts).
import { randomUUID } from "node:crypto";

import { Effect, Option, Schema } from "effect";
import type { RequestLogger } from "evlog";
import { call, EvlogLogger } from "iii-effect";
import {
  stateGet,
  stateList,
  stateSet,
  stateSwap,
  stateTake,
} from "iii-effect/state";

import { AccountState, changed, Login, SiteUnavailable } from "./contracts.ts";
import { siteEntry } from "./registry.ts";

const ACCOUNTS = "web-sessions.accounts";

export const Account = Schema.Struct({
  ...AccountState.fields,
  attempt: Schema.optionalKey(Schema.String),
  login: Schema.optionalKey(Login),
});
export type Account = typeof Account.Type;
export type SignInFinished = (saved: Account) => Effect.Effect<void>;

// Only live calls own a pending record. After a restart a check can recover it.
const activeAttempts = new Set<string>();

export const activeSignIn = (rec: Account) =>
  rec.attempt !== undefined && activeAttempts.has(rec.attempt);

export const newAttempt = () => {
  const attempt = randomUUID();
  activeAttempts.add(attempt);
  const finished = Effect.sync(() => {
    activeAttempts.delete(attempt);
  });
  return { attempt, finished };
};

// The previous decoder drops extra properties. Even one would leave its compare-and-set
// unable to match the stored record. Keep a readable reference in its existing fix field.
// These sentences identify the reason even after the advice that follows them changes.
const reference = "Sign-in in progress. Reference ";
const reconnect = "Reconnect in progress. Reference ";
const ending = "This sign-in does not renew itself. It ends at ";
const explanations = [
  ["account_not_found", "Connect could not find this account."],
  ["check_refused", "The account could not be verified."],
  ["not_confirmed", "The sign-in could not be confirmed."],
  ["sign_in_incomplete", "Sign-in did not finish."],
  ["sign_in_interrupted", "The sign-in tab could no longer be read."],
  ["sign_in_unavailable", "Sign-in is unavailable."],
] as const;
const httpStatus = /^The site returned HTTP (?<status>[4-9]\d{2})\. /u;

const storedAccount = (rec: Account): Account => {
  const { attempt, check_status: status, ends_at: endsAt, ...base } = rec;
  if (attempt !== undefined) {
    const prefix = rec.state === "connected" ? reconnect : reference;
    const ends =
      rec.state === "connected" && endsAt !== undefined
        ? ` ${ending}${endsAt}`
        : "";
    return { ...base, state: "signing_in", fix: `${prefix}${attempt}${ends}` };
  }
  if (endsAt !== undefined) {
    return { ...base, fix: `${ending}${endsAt}` };
  }
  const entry = explanations.find(([why]) => why === rec.why);
  if (entry === undefined) {
    return base;
  }
  const http = status === undefined ? "" : `The site returned HTTP ${status}. `;
  return {
    ...base,
    why: "sign_in_failed",
    fix: `${entry[1]} ${http}${rec.fix ?? ""}`,
  };
};

const restoredAccount = (rec: Account): Account => {
  const { fix, ...base } = rec;
  if (rec.state === "signing_in" && fix?.startsWith(reconnect) === true) {
    const [attempt = "", ends_at] = fix
      .slice(reconnect.length)
      .split(` ${ending}`);
    const works = { ...base, state: "connected" as const, attempt };
    return ends_at === undefined ? works : { ...works, ends_at };
  }
  if (rec.state === "signing_in" && fix?.startsWith(reference) === true) {
    return { ...base, attempt: fix.slice(reference.length) };
  }
  if (rec.state === "connected" && fix?.startsWith(ending) === true) {
    return { ...base, ends_at: fix.slice(ending.length) };
  }
  if (rec.why !== "sign_in_failed" || fix === undefined) {
    return rec;
  }
  const entry = explanations.find(([, words]) => fix.startsWith(`${words} `));
  if (entry === undefined) {
    return rec;
  }
  const [why, words] = entry;
  const advice = fix.slice(words.length + 1);
  const match = why === "check_refused" ? httpStatus.exec(advice) : null;
  return match === null
    ? { ...rec, why, fix: advice }
    : {
        ...rec,
        why,
        fix: advice.slice(match[0].length),
        check_status: Number(match.groups?.status),
      };
};

const unavailable = (site: string) => (failure: { readonly message: string }) =>
  new SiteUnavailable({
    reason: `iii's state worker: ${failure.message}`,
    site,
  });

const decodeOr = <A>(
  schema: Schema.Codec<A, unknown>,
  value: unknown
): Option.Option<A> =>
  value === null || value === undefined
    ? Option.none()
    : Option.getSuccess(Schema.decodeUnknownResult(schema)(value));

/** A site's description, as its owner last registered it (registry.ts). */
export const findSite = (id: string) =>
  siteEntry(id).pipe(Effect.map(Option.map((e) => e.value.site)));

export const accountKey = (site: string, account: string) =>
  `${site}/${account}`;

// What each account was before the sign-ins its record names, by attempt. Kept while the record can
// name one, not while it runs: one that ended may not have reached the record, and the next start
// goes back to before it.
const earlier = new Map<string, ReadonlyMap<string, Account>>();

/** Remembers what `next`'s account was before that attempt, beside what `stored`'s remembers. */
export const rememberBack = (
  next: Account,
  stored: Option.Option<Account>,
  back: Account | undefined
) => {
  const key = accountKey(next.site, next.account);
  const states = new Map<string, Account>();
  const last = Option.getOrUndefined(stored);
  for (const [rec, state] of [
    [last, last === undefined ? undefined : backOf(last)],
    [next, back],
  ] as const) {
    if (rec?.attempt !== undefined && state !== undefined) {
      states.set(rec.attempt, state);
    }
  }
  earlier.set(key, states);
};

/** What an account is again once its open sign-in is ended, where that is known. */
export const backOf = ({ account, attempt, site }: Account) =>
  attempt === undefined
    ? undefined
    : earlier.get(accountKey(site, account))?.get(attempt);

export const findAccount = (site: string, account: string) =>
  call(stateGet, { key: accountKey(site, account), scope: ACCOUNTS }).pipe(
    Effect.map((value) =>
      decodeOr(Account, value).pipe(Option.map(restoredAccount))
    ),
    Effect.mapError(unavailable(site))
  );

export const sameAccount = Schema.toEquivalence(Account);

/** The whole snapshot matters for a background check, including when it was checked. */
export const stillCurrent = (rec: Account) =>
  findAccount(rec.site, rec.account).pipe(
    Effect.map(Option.exists((stored) => sameAccount(stored, rec)))
  );

export const listAccounts = (site?: string) =>
  call(stateList, { scope: ACCOUNTS }).pipe(
    Effect.map((values) =>
      values
        .flatMap((value) => Option.toArray(decodeOr(Account, value)))
        .map(restoredAccount)
        .filter((a) => site === undefined || a.site === site)
        .toSorted((a, b) =>
          accountKey(a.site, a.account).localeCompare(
            accountKey(b.site, b.account)
          )
        )
    ),
    Effect.mapError(unavailable(site ?? "web-sessions"))
  );

/** A new attempt or result replaces all of the last check's explanation. */
export const withoutReason = (rec: Account) => {
  const {
    attempt: _attempt,
    check_status: _status,
    ends_at: _ends,
    fix: _fix,
    why: _why,
    ...rest
  } = rec;
  return rest;
};

/** A connected account whose sign-in stays as it is, with the end that one has. */
export const stillConnected = (rec: Account): Account => {
  const { ends_at } = rec;
  const works = withoutReason(rec);
  return ends_at === undefined ? works : { ...works, ends_at };
};

/** What others may see of an account: never its login references. */
export const publicState = (a: Account): AccountState => {
  const { attempt: _attempt, login: _login, ...shown } = a;
  return activeSignIn(a) ? { ...shown, state: "signing_in" } : shown;
};

/** Fields for the wide event the work runs in, when it runs in one. */
const onCurrentEvent = (fields: Parameters<RequestLogger["set"]>[0]) =>
  Effect.serviceOption(EvlogLogger).pipe(
    Effect.flatMap((found) =>
      Option.isSome(found)
        ? Effect.sync(() => {
            found.value.set(fields);
          })
        : Effect.void
    )
  );

const notRaised = (why: string) =>
  onCurrentEvent({ web: { changed_not_raised: why } });

/**
 * Raised once. When it is refused or fails (a new connection's first calls arrive without the
 * engine naming their caller), the call's wide event says why: observers reconcile from
 * web-sessions::accounts::list, which carries the same fields.
 */
export const announce = (state: typeof changed.input.Type) =>
  call(changed, state).pipe(
    Effect.asVoid,
    Effect.catchTags({
      CallFailed: ({ code }) => notRaised(code),
      NotAllowed: ({ _tag }) => notRaised(_tag),
    })
  );

const CHANGED = "The account changed. Check its sign-in before trying again.";

/** Whether saving an account was refused since another wrote it first: then nothing was saved. */
export const wasRefused = ({ reason }: SiteUnavailable) => reason === CHANGED;

/**
 * Store an account's new state, and tell observers when its state or reason changed, with `also`
 * what the event says beside the account's own state. The event is best effort: an account is
 * never left unsaved because nobody listened.
 */
export const saveAccount = (
  next: Account,
  expected?: Option.Option<Account>,
  finished?: SignInFinished,
  also: Pick<typeof changed.input.Type, "looks_again"> = {}
) =>
  Effect.gen(function* save() {
    const before = expected ?? (yield* findAccount(next.site, next.account));
    const write = {
      key: accountKey(next.site, next.account),
      scope: ACCOUNTS,
      value: storedAccount(next),
    };
    if (expected === undefined) {
      yield* call(stateSet, write).pipe(
        Effect.mapError(unavailable(next.site))
      );
    } else {
      // Continue may have connected the account since this start read it.
      const { swapped } = yield* call(stateSwap, {
        ...write,
        expected: expected.pipe(
          Option.map(storedAccount),
          Option.getOrUndefined
        ),
      }).pipe(Effect.mapError(unavailable(next.site)));
      if (!swapped) {
        return yield* new SiteUnavailable({
          site: next.site,
          reason: CHANGED,
        });
      }
    }
    // Make the result readable before its hint, even for two identical refusals.
    if (finished !== undefined) {
      yield* finished(next);
    }
    yield* onCurrentEvent({
      web: { saved: { state: next.state, why: next.why } },
    });
    const moved = Option.match(before, {
      onNone: () => true,
      onSome: (b) =>
        // A refused tab can leave the live set before its record is restored.
        // Ending the stored attempt still ends the wait observers saw.
        (b.attempt !== undefined && next.attempt === undefined) ||
        publicState(b).state !== publicState(next).state ||
        b.why !== next.why ||
        b.fix !== next.fix ||
        b.check_status !== next.check_status,
    });
    if (moved || finished !== undefined) {
      yield* announce({ ...publicState(next), ...also });
    }
  });

export const removeAccount = (site: string, account: string) =>
  Effect.suspend(() => {
    // Whatever the store answers: its session is gone, so nothing goes back to before.
    earlier.delete(accountKey(site, account));
    return call(stateTake, {
      key: accountKey(site, account),
      scope: ACCOUNTS,
    });
  }).pipe(
    Effect.map((value) => value !== null && value !== undefined),
    Effect.mapError(unavailable(site))
  );
