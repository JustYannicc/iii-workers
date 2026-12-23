// Checking an account against its service: is the saved sign-in or key still good, and who is it.
// A revoked one is found here before something needs it; an unreachable service changes nothing.
import { Clock, Effect, Option, Semaphore, Struct } from "effect";

import {
  accountsOf,
  announceConnected,
  createAccount,
  keyOf,
  membersOf,
  keepingInputs,
  modifyAccount,
  now,
  onOf,
  boundOf,
  personConflict,
  pickService,
  sameAccount,
  sameKey,
  services,
  setDefault,
  someoneElses,
  storedAccount,
  suiteName,
  updateAccount,
  withNewAccountId,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { sharesApp } from "./apart.ts";
import {
  identityBound,
  identityOrigin,
  identityRequest,
  sendAs,
  whoIs,
} from "./api.ts";
import { oneInApp } from "./app-lock.ts";
import { CheckingAccount, missedCheck, retryDue } from "./check-retry.ts";
import type { Wake } from "./check-retry.ts";
import { isAmazon, isOAuth, readByOwner } from "./contracts.ts";
import type { AccountStatus, Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { fromSaid } from "./failures.ts";
import { PENDING_SETTLES_AFTER_MS } from "./grant.ts";
import { withNamedPlaceholder } from "./identity-repair.ts";
import { markIfOrphaned } from "./keep-renewal.ts";
import { noteKeyEnd } from "./key-end.ts";
import { beginObservation } from "./limits.ts";
import { mayUseKeyOf } from "./owner-only.ts";
import {
  kindSaid,
  nameOf,
  say,
  sayingOf,
  statusSaid,
  suiteNameOf,
} from "./said.ts";
import type { Said } from "./said.ts";
import { settings } from "./settings.ts";
import { hasSite } from "./sites.ts";
import { accountOf, keyName, secretRef } from "./token-store.ts";

export type Checked = typeof AccountStatus.Type | "unreachable";

const saveCheck = (
  record: AccountRecord,
  change: (current: AccountRecord) => AccountRecord
) =>
  updateAccount(record, (current) =>
    current.status === "connected" &&
    sameAccount(current, record) &&
    sameKey(current, record)
      ? change(current)
      : current
  );

const noted = (record: AccountRecord, error: Said, at: string, wake: Wake) =>
  saveCheck(record, (current) => {
    const failure = sayingOf(error);
    const retry = missedCheck(current, failure, Date.parse(at), wake);
    if (retry !== undefined) {
      return {
        ...current,
        check_retry: retry,
      };
    }
    return {
      ...Struct.omit(current, ["check_retry"]),
      checked_at: at,
      last_error: failure,
    };
  });

/** Ask the service who this account is. Renews the token on the way when it is due. */
export const checkAccount = Effect.fn("connect.check")(function* checkAccount(
  service: Service,
  record: AccountRecord,
  wake: Wake = "timer"
) {
  if (record.status === "needs_sign_in") {
    return "needs_sign_in";
  }
  const credentials = yield* Credentials;
  if (!identityBound(service, record)) {
    yield* credentials.broken(
      service,
      record,
      say("check.identity-moved", { suite: suiteNameOf(service) })
    );
    return "needs_sign_in";
  }
  const asked = identityRequest(service);
  // A key with nothing to ask is as good as its presence in the store. The check's own request is
  // judged as the identity check: a 4xx whose body names the token refused is a 401 there.
  const answer = yield* (
    asked === undefined
      ? credentials.token(service, record).pipe(
          Effect.as({
            body: null,
            content_type: null,
            credentialed: true,
            headers: {},
            status: 200,
          })
        )
      : sendAs(
          service,
          yield* beginObservation(record),
          asked,
          undefined,
          [],
          undefined,
          "identity-check"
        )
  ).pipe(Effect.provideService(CheckingAccount, true), Effect.result);
  const at = yield* now;
  if (answer._tag === "Failure") {
    const { failure } = answer;
    if (failure._tag === "SignInRequired") {
      // A blocked site or a service that is off refuses without changing the
      // account. Stop its pending retry too, or every tick refreshes the page.
      if (record.check_retry !== undefined) {
        yield* saveCheck(record, (current) =>
          Struct.omit(current, ["check_retry"])
        );
      }
      return "needs_sign_in";
    }
    // The failures connect raised itself pass on their words; anything else is said by its kind.
    yield* noted(
      record,
      failure._tag === "ServiceUnavailable" || failure._tag === "RequestRefused"
        ? fromSaid(failure)
        : kindSaid(failure._tag),
      at,
      wake
    );
    return "unreachable";
  }
  const { status } = answer.success;
  // A 403 by itself can mean missing permission. A declared token refusal was
  // already judged as a 401 and handled by sendAs.
  if (status !== 200) {
    yield* noted(
      record,
      say("check.answered", {
        answer: statusSaid(status),
        service: nameOf(service),
      }),
      at,
      wake
    );
    return "unreachable";
  }
  yield* saveCheck(record, (current) => ({
    // A placeholder identity still named as a link once started is named as the account now.
    ...Struct.omit(withNamedPlaceholder(current), [
      "last_error",
      "check_retry",
    ]),
    checked_at: at,
  }));
  yield* noteKeyEnd(service, record);
  return "connected";
});

/** Whether two services ask the provider for exactly the same, so a grant can't tell them apart. */
const asksTheSame = (a: Service, b: Service) =>
  isOAuth(a) &&
  isOAuth(b) &&
  a.auth.scopes.toSorted().join(" ") === b.auth.scopes.toSorted().join(" ");

/**
 * Whether a grant shows that a person wanted this service. One to turn on by itself, asking for
 * the same as another (Google Cloud's four), may have been left out: the grant would not say so.
 */
const shownBy = (
  scopes: readonly string[],
  member: Service,
  members: readonly Service[]
) =>
  isOAuth(member) &&
  member.auth.scopes.every((scope) => scopes.includes(scope)) &&
  !(
    member.opt_in === true &&
    members.some((other) => other !== member && asksTheSame(other, member))
  );

/**
 * The record a stored sign-in is tried with: the account as it was, or a new one, which turns on
 * the services of the suite that the stored grant shows, at today's addresses.
 */
const trialOf = (
  members: readonly Service[],
  owner: { readonly service: string; readonly account: string },
  clientId: string,
  scopes: readonly string[],
  known: AccountRecord | undefined,
  at: string
): AccountRecord => {
  const identity = members
    .map(identityOrigin)
    .find((origin) => origin !== undefined);
  return {
    ...(known === undefined
      ? {
          connected_at: at,
          identity: { id: "", name: "" },
          ...(identity === undefined ? {} : { identity_origin: identity }),
          on: Object.fromEntries(
            members
              .filter((member) => shownBy(scopes, member, members))
              .map((member) => [member.id, boundOf(member)])
          ),
          scopes,
        }
      : Struct.omit(known, ["reason", "last_error", "check_retry"])),
    account: owner.account,
    client_id: clientId,
    service: owner.service,
    status: "connected",
  };
};

// Names being tried right now. Connect's own writes raise change notices too, so several can
// arrive for one name; one trial at a time is enough.
const trying = new Set<string>();

/**
 * A sign-in appeared or changed in the store, and its account is not working: it waits for a
 * person, or the engine has no record of it at all, as after its records were lost and the
 * sign-ins were put back from a copy. The stored sign-in is tried without touching any record.
 * Only if the service accepts it and says who it is, and nobody changed the account in the
 * meantime, is the account connected again, or made.
 */
export const recover = Effect.fn("connect.recover")(function* recover(
  name: string,
  // A sign-in page saves the sign-in a moment before its account: let it finish first.
  settled: Effect.Effect<void> = Effect.sleep("2 seconds")
) {
  const owner = accountOf(name);
  if (owner === undefined || trying.has(name)) {
    return;
  }
  // Taken and given back as one: an interrupted trial never leaves the name blocked.
  yield* Effect.acquireUseRelease(
    Effect.sync(() => {
      trying.add(name);
    }),
    () => attempt(owner, settled),
    () =>
      Effect.sync(() => {
        trying.delete(name);
      })
  );
});

/** The record to try the stored sign-in with, if one is stored and names its client. */
const storedTrial = Effect.fnUntraced(function* storedTrial(
  owner: { readonly service: string; readonly account: string },
  members: readonly Service[],
  known: AccountRecord | undefined,
  at: string
) {
  // An account nobody has a record of can be made only from a sign-in that names its client,
  // and not for a service whose address is each account's own: the store does not keep it.
  if (known === undefined && members.some(hasSite)) {
    return Option.none<AccountRecord>();
  }
  // An Amazon device account is never connected again from its stored sign-in. Its description
  // asks nobody who is signed in, and a trial hands back the stored access token without reaching
  // Amazon, so it would prove nothing: an account marked as waiting for a person on purpose (its
  // suite's sign-in changed, Amazon refused a renewed token) would come back on its own when its
  // sign-in moved in the store, as a rename moves it. Signing in again is how it comes back.
  // A token-only identity requires a direct sign-in. A trial cannot establish it.
  if (
    members.some(
      (member) => isAmazon(member) || member.identity?.from !== undefined
    )
  ) {
    return Option.none<AccountRecord>();
  }
  const stored = yield* (yield* Credentials)
    .stored(owner.service, owner.account)
    .pipe(Effect.orElseSucceed(() => Option.none()));
  const clientId = known?.client_id ?? Option.getOrUndefined(stored)?.clientId;
  if (Option.isNone(stored) || clientId === undefined) {
    return Option.none<AccountRecord>();
  }
  // Only a grant of a sign-in whose account was saved and accepted, and of this account: a
  // pending one is a sign-in still finishing or one refused (a renewal that lost), and one that
  // names another account id was written for another account under the same name.
  const { accountId, pending } = stored.value;
  if (
    pending ||
    (accountId !== undefined &&
      known?.account_id !== undefined &&
      accountId !== known.account_id)
  ) {
    return Option.none<AccountRecord>();
  }
  const trial = trialOf(
    members,
    owner,
    clientId,
    known?.scopes ?? stored.value.scopes ?? [],
    known,
    at
  );
  // An account made from a grant takes the account id the grant was written for.
  return Option.some(
    known === undefined && accountId !== undefined
      ? { ...trial, account_id: accountId }
      : trial
  );
});

/**
 * Makes an account again, unless by now its name is someone else's in a suite of the same app, or
 * the person has another account in its own.
 */
const createUnlessTaken = (record: ReturnType<typeof withNewAccountId>) =>
  Effect.gen(function* creating() {
    const { account, identity, service, site } = record;
    const taken =
      personConflict(yield* accountsOf(service), account, identity.id, site) !==
        undefined ||
      (sharesApp(service) &&
        (yield* someoneElses(service, identity.id, account)));
    if (taken) {
      yield* Effect.logInfo(
        `a sign-in put back for ${service} was not made an account: its name or its person has one`
      );
      return false;
    }
    return yield* createAccount(record);
  }).pipe(oneInApp(record.service));

const attempt = Effect.fnUntraced(function* attempt(
  owner: { readonly service: string; readonly account: string },
  settled: Effect.Effect<void>
) {
  yield* settled;
  // Most notices are connect's own renewals, of an account that works: one read says so.
  const first = yield* storedAccount(owner);
  if (Option.isSome(first) && first.value.status === "connected") {
    return;
  }
  const [members, all] = yield* Effect.all(
    [membersOf(owner.service), accountsOf(owner.service)],
    { concurrency: "unbounded" }
  );
  const known = all.find((record) => record.account === owner.account);
  // A store change can come from any worker: an account of a service only its owner reads is
  // not tried for one, and waits for a person or its owner.
  if (
    members.length === 0 ||
    members.some(readByOwner) ||
    known?.status === "connected"
  ) {
    return;
  }
  const credentials = yield* Credentials;
  const at = yield* now;
  const made = yield* storedTrial(owner, members, known, at);
  if (Option.isNone(made)) {
    return;
  }
  const trial = made.value;
  const service = pickService(members, trial);
  if (
    Option.isNone(service) ||
    onOf(trial)[service.value.id] === undefined ||
    !identityBound(service.value, trial)
  ) {
    return;
  }
  const answer = yield* credentials.trial(service.value, trial).pipe(
    Effect.flatMap((token) => whoIs(service.value, token, trial.client_id)),
    Effect.option,
    Effect.map(Option.flatten)
  );
  const identity = answer.pipe(
    Option.flatMap((who) => Option.fromNullishOr(who.identity)),
    Option.filter(
      (who) =>
        personConflict(all, owner.account, who.id, known?.site) === undefined
    )
  );
  // The account as it is now: anything but what was found at the start is someone else's
  // doing (a sign-in finished, a removal, a rename), and theirs stands.
  const current = yield* storedAccount(trial);
  const untouched =
    known === undefined
      ? Option.isNone(current)
      : Option.isSome(current) && current.value.status === "needs_sign_in";
  if (Option.isNone(identity) || !untouched) {
    return;
  }
  const record = { ...trial, checked_at: at, identity: identity.value };
  // Written only as it was found: made only while there is none, connected again only while it
  // is the same account and still waits for a person.
  const written =
    known === undefined
      ? yield* createUnlessTaken(withNewAccountId(record))
      : Option.isSome(
          yield* modifyAccount(record, (stored) =>
            stored.status === "needs_sign_in" &&
            stored.account_id === known.account_id
              ? Option.some(keepingInputs(record, stored))
              : Option.none()
          )
        );
  if (!written) {
    return;
  }
  if (all.length === 0) {
    yield* setDefault(owner.service, owner.account);
  }
  yield* Effect.logInfo(
    `${owner.service} (${owner.account}) works with the sign-in now in the store`
  );
  yield* announceConnected(suiteName(service.value), record, at);
});

/**
 * A key changed in the store. Accounts that point at it and wait for a person are tried with it,
 * and connected again when the service accepts it as the same person's.
 */
export const recoverKeys = Effect.fn("connect.recoverKeys")(
  function* recoverKeys(name: string) {
    const reference = secretRef(name);
    // A sign-in is never a key, and most changes on the engine are neither.
    if (keyName(reference) === undefined) {
      return;
    }
    const waiting = (yield* accountsOf()).filter(
      (record) =>
        record.secret === reference && record.status === "needs_sign_in"
    );
    if (waiting.length === 0) {
      return;
    }
    const [credentials, known] = yield* Effect.all([
      Credentials,
      services.list,
    ]);
    yield* Effect.forEach(
      waiting,
      Effect.fnUntraced(function* retry(record) {
        const members = known.filter(
          (member) => (member.suite?.id ?? member.id) === record.service
        );
        // A store change can come from any worker: a key only its owner reads is not sent for
        // one, and its account waits for a person or its owner.
        if (members.some(readByOwner)) {
          return;
        }
        const service = pickService(members, record);
        if (Option.isNone(service) || !identityBound(service.value, record)) {
          return;
        }
        const trial = {
          ...Struct.omit(record, ["reason"]),
          status: "connected" as const,
        };
        const works = yield* credentials.trial(service.value, trial).pipe(
          Effect.flatMap((token) =>
            whoIs(service.value, token, trial.client_id)
          ),
          Effect.map(
            Option.match({
              // Nothing to ask: a key that can be read is as good as it gets.
              onNone: () => true,
              onSome: (who) => who.identity?.id === record.identity.id,
            })
          ),
          Effect.orElseSucceed(() => false)
        );
        if (!works) {
          return;
        }
        const at = yield* now;
        // Built on the account as it is stored when written, and only while it still waits for
        // this key: nothing written meanwhile, an input given among it, is put back as it was.
        const revived = yield* modifyAccount(record, (current) =>
          current.status === "needs_sign_in" &&
          current.secret === reference &&
          sameAccount(current, record)
            ? Option.some({
                ...Struct.omit(current, [
                  "reason",
                  "last_error",
                  "check_retry",
                ]),
                checked_at: at,
                status: "connected" as const,
              })
            : Option.none()
        );
        if (Option.isSome(revived)) {
          yield* announceConnected(
            suiteName(service.value),
            revived.value.after,
            at
          );
        }
      }),
      { discard: true }
    );
  }
);

/**
 * Settle the grants sign-ins left pending (keep-renewal.ts): a refused renewal's that could not be
 * taken back then, or one whose account write could not be told. One whose account was saved with
 * that very write (the grant's account id and the record's `grant_generation`) is accepted; any
 * other is taken back, that write alone. One written in the last few minutes may
 * belong to a sign-in still finishing, and waits.
 */
export const settlePending = Effect.fn("connect.settlePending")(
  function* settlePending(
    // A sign-in has this long between storing its grant and saving its account.
    olderThanMs: number = PENDING_SETTLES_AFTER_MS
  ) {
    const credentials = yield* Credentials;
    const at = yield* Clock.currentTimeMillis;
    const pending = yield* credentials.pendingGrants.pipe(
      Effect.tapError(() =>
        Effect.logWarning(
          "pending sign-ins not settled: the store did not answer"
        )
      ),
      Effect.orElseSucceed(
        (): Effect.Success<typeof credentials.pendingGrants> => []
      )
    );
    yield* Effect.forEach(
      pending,
      ({ accountId, written, writtenAt }) =>
        Effect.gen(function* settleOne() {
          if (writtenAt !== undefined && at - writtenAt < olderThanMs) {
            return;
          }
          // A state call that dies settles nothing for this grant; the rest of the round goes on.
          const record = Option.getOrUndefined(yield* storedAccount(written));
          // Accepted only where the account under the name was saved with this very write: a
          // refresh or a check of the account since proves nothing about which grant it is.
          const saved =
            record !== undefined &&
            accountId !== undefined &&
            record.account_id === accountId &&
            record.grant_generation === written.generation;
          const settled = yield* (
            saved
              ? credentials.accept(written).pipe(Effect.as("accepted" as const))
              : credentials.discard(written)
          ).pipe(
            Effect.tapError(() =>
              Effect.logWarning(
                `${written.service} (${written.account}): its pending sign-in is settled on the next check`
              )
            ),
            Effect.orElseSucceed(() => "later" as const)
          );
          // The grant taken back was the one stored under the name: an account there whose own
          // grant it had replaced has none any more.
          if (settled === "discarded" && record !== undefined) {
            const [member] = yield* membersOf(record.service);
            yield* markIfOrphaned(
              credentials.stored,
              member === undefined ? record.service : suiteName(member),
              record,
              say("credentials.no-sign-in")
            );
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `${written.service} (${written.account}): its pending sign-in is settled on the next check`,
              cause
            )
          )
        ),
      { discard: true }
    );
  }
);

/**
 * The least time between two unforced checks of an account whose key only its owner reads: any
 * worker that can change connect's settings sets check_every_hours, so it never sends that key
 * more often than this, whatever the setting says.
 */
export const OWNER_READ_FLOOR_HOURS = 1;

// A timer, a successful read and the daily check can coincide. Read the records
// inside the permit so a second round sees what the first already settled.
const rounds = Semaphore.makeUnsafe(1);

type Round = "due" | "force" | Wake;

const due = (
  record: AccountRecord,
  members: readonly Service[],
  at: number,
  hours: number,
  round: Round
) => {
  const age =
    record.checked_at === undefined
      ? Infinity
      : at - Date.parse(record.checked_at);
  if (members.some(readByOwner) && age < OWNER_READ_FLOOR_HOURS * 3_600_000) {
    return false;
  }
  if (record.check_retry !== undefined) {
    const wake = round === "force" || round === "due" ? "timer" : round;
    return retryDue(record.check_retry, at, wake);
  }
  return (round === "force" || round === "due") && age >= hours * 3_600_000;
};

const sweep = Effect.fnUntraced(function* sweep(round: Round) {
  const { check_every_hours: hours } = yield* settings.get;
  const at = yield* Clock.currentTimeMillis;
  const ordinary = round === "force" || round === "due";
  const records = (yield* accountsOf()).filter(
    (record) =>
      record.status === "connected" &&
      (ordinary || record.check_retry !== undefined)
  );
  const known = records.length === 0 ? [] : yield* services.list;
  // A web account's session is web-sessions' to check and renew; its list keeps the record.
  const web = new Set(
    known
      .filter((service) => service.auth.type === "web_session")
      .map((service) => service.suite?.id ?? service.id)
  );
  // One account at a time, even when all of them missed the same check.
  const results = yield* Effect.forEach(
    records.filter((record) => !web.has(record.service)),
    Effect.fnUntraced(function* checkDue(record) {
      const members = known.filter(
        (member) => (member.suite?.id ?? member.id) === record.service
      );
      // A forced check reaches the accounts of a key only its owner reads only for that owner.
      if (
        !(
          due(record, members, at, hours, round) ||
          (round === "force" && (yield* mayUseKeyOf(members)))
        )
      ) {
        return [];
      }
      // Any service the account has on can say whether its sign-in still works.
      const service = pickService(members, record);
      // The service may have been removed. Leave its retry for registration,
      // without notifying the page of a check that never ran.
      if (!ordinary && Option.isNone(service)) {
        return [];
      }
      const result: Checked = Option.isNone(service)
        ? "unreachable"
        : yield* checkAccount(
            service.value,
            record,
            round === "store" ? "store" : "timer"
          );
      return [[keyOf(record.service, record.account), result] as const];
    }),
    { concurrency: 1 }
  );
  const listed = (wanted: Checked) =>
    results
      .flat()
      .filter(([, result]) => result === wanted)
      .map(([name]) => name);
  return {
    checked: listed("connected"),
    needs_sign_in: listed("needs_sign_in"),
    unreachable: listed("unreachable"),
  };
});

export const retryChecks = (wake: Wake) =>
  sweep(wake).pipe(Semaphore.withPermits(rounds, 1));

export const checkAll = Effect.fn("connect.checkAll")(function* checkAll(
  force: boolean
) {
  // The sweep's failure (a state call that died) never holds up the checks.
  yield* settlePending().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("pending sign-ins not settled this round", cause)
    )
  );
  return yield* sweep(force ? "force" : "due").pipe(
    Semaphore.withPermits(rounds, 1)
  );
});
