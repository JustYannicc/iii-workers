// Checking an account against its service: is the saved sign-in or key still good, and who is it.
// A revoked one is found here before something needs it; an unreachable service changes nothing.
import { Clock, Effect, Option, Semaphore, Struct } from "effect";
import type { Types } from "effect";
import { sayingChanges } from "iii-effect";

import {
  accountsOf,
  announceConnected,
  createAccount,
  keyOf,
  membersOf,
  keepingGiven,
  MISSES,
  withoutMisses,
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
  suiteOf,
  updateAccount,
  withNewAccountId,
  workedNow,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { isForAgents, sharesApp } from "./apart.ts";
import { askApisOf } from "./api-states.ts";
import {
  asksSuiteWith,
  emailIn,
  identityBound,
  identityOrigin,
  provingRequest,
  sendAs,
  tryProof,
  unknownCredential,
  wentThrough,
  whoIs,
} from "./api.ts";
import type { SentAnswer } from "./api.ts";
import { oneInApp } from "./app-lock.ts";
import { latestLaunch } from "./browser-launch.ts";
import {
  CheckingAccount,
  limitsCallers,
  missedCheck,
  MOST_PAID_AGAIN,
  nextNo,
  OWNER_READ_FLOOR_HOURS,
  OWNER_READ_WAITS,
  paidMiss,
  RED_AGAIN_MS,
  retryDue,
  SERVICE_WAITS,
} from "./check-retry.ts";
import type { Waits, Wake } from "./check-retry.ts";
import { isAmazon, isOAuth, readByOwner } from "./contracts.ts";
import type { AccountStatus, Service } from "./contracts.ts";
import { credentialOf } from "./credential-parts.ts";
import { Credentials } from "./credentials.ts";
import { fromSaid } from "./failures.ts";
import type { Named } from "./first-checks.ts";
import { PENDING_SETTLES_AFTER_MS } from "./grant.ts";
import { withNamedPlaceholder } from "./identity-repair.ts";
import { withoutTheirs } from "./inputs-ahead.ts";
import { whileHeld } from "./inputs-kept.ts";
import { letGoOfTheirs } from "./inputs.ts";
import { markIfOrphaned } from "./keep-renewal.ts";
import { asksKeyEnd, noteKeyEnd } from "./key-end.ts";
import { beginObservation } from "./limits.ts";
import { mayUseKeyOf } from "./owner-only.ts";
import { rereadPages } from "./pages-reread.ts";
import {
  bestToProve,
  canProve,
  costsToProve,
  lacksAppSecret,
  launchCheckOf,
  proofKept,
  provedAt,
  READ_DENIED,
  awaitsAppSecret,
  isRed,
  refusesAccount,
  RENEWAL_FAILS,
  RENEWAL_REFUSED,
  speaksForAccount,
  staysSo,
} from "./proof.ts";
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
import { TokenUseNow } from "./token-use.ts";

export type Checked = typeof AccountStatus.Type | "unreachable";

const saveCheck = (
  record: AccountRecord,
  change: (current: AccountRecord) => AccountRecord
) =>
  updateAccount(record, (current) =>
    current.status === "connected" &&
    sameAccount(current, record) &&
    sameKey(current, record) &&
    // An answer for the sign-in before says nothing of the one made since.
    credentialOf(current) === credentialOf(record)
      ? change(current)
      : current
  );

/**
 * What a missed check leaves of an account whose check costs something: how many were made, and when
 * it is made again, which only an account that never worked has, while its service has not answered.
 */
const paidFor = (
  service: Service,
  current: AccountRecord,
  missed: AccountRecord,
  at: string,
  /** Whether it was sent at all, and whether the service left it unanswered. */
  { sent, unanswered }: { readonly sent: boolean; readonly unanswered: boolean }
): AccountRecord => {
  if (!costsToProve(service)) {
    return missed;
  }
  const { check_retry: retry, ...rest } = missed;
  const works = provedAt(current, service) !== undefined;
  const made = current.paid_checks ?? 0;
  if (!sent) {
    // Trouble of this server's neither starts a paid check again nor brings the next one forward.
    const next =
      made === 0
        ? (retry ?? {
            attempts: 1,
            early: true,
            next: Date.parse(at) + RED_AGAIN_MS,
            store: false,
          })
        : current.check_retry;
    return works || next === undefined ? rest : { ...rest, check_retry: next };
  }
  return works || !unanswered
    ? { ...rest, paid_checks: made + 1 }
    : { ...rest, ...paidMiss(made, Date.parse(at)) };
};

const noted = (
  service: Service,
  record: AccountRecord,
  error: Said,
  at: string,
  wake: Wake,
  /** When to ask again a service that gave no usable answer; none waits for the next round. */
  waits: Waits | undefined
) =>
  saveCheck(record, (stored) => {
    const current = { ...stored, ...proofKept(stored, service) };
    const failure = sayingOf(error);
    // What a renewal was refused with is on the record already, with when it is asked again: that
    // its app has no client secret, or a first refusal.
    if (lacksAppSecret(failure) && awaitsAppSecret(stored)) {
      return stored;
    }
    if (
      (failure.id === RENEWAL_REFUSED || failure.id === RENEWAL_FAILS) &&
      (current.first_no?.of === "renewal" ||
        current.first_no?.of === "renewal_403")
    ) {
      return stored;
    }
    // A refusal stands until something works: a check nobody answered does not take it back.
    const standing =
      isRed(current) && !staysSo(failure) ? current.last_error : undefined;
    const retry = missedCheck(current, failure, Date.parse(at), wake, waits);
    // What happened on this server, before anything was sent.
    const denied = failure.id === READ_DENIED;
    const here = missedCheck(current, failure, 0, wake) !== undefined;
    const paid = { sent: !here && !denied, unanswered: waits !== undefined };
    if (retry === undefined) {
      const answered = {
        ...Struct.omit(current, ["check_retry"]),
        checked_at: at,
        last_error: standing ?? failure,
      };
      return paidFor(service, current, answered, at, paid);
    }
    const missed: Types.Mutable<AccountRecord> = {
      ...current,
      check_retry: retry,
    };
    // This server's trouble is said by check_pending alone, and the service's by name. Where no
    // check follows by itself, nothing is pending, so it is said by name too.
    const follows =
      !costsToProve(service) || provedAt(current, service) === undefined;
    if (standing === undefined && !(here && follows)) {
      missed.last_error = failure;
    }
    return paidFor(service, current, missed, at, paid);
  });

/** What of an answer tells how a check went. */
type Answer = Pick<SentAnswer, "headers" | "status" | "unconfirmed">;

/**
 * Whether an answer says only that the service is in trouble, or has had enough for now: a 429, a
 * 5xx, a 403 that says when to come back or that none are left, as GitHub limits its callers, or a
 * 401 nobody could confirm.
 */
const inTrouble = ({ headers, status, unconfirmed }: Answer): boolean =>
  status === 429 ||
  status >= 500 ||
  unconfirmed === true ||
  (status === 403 && limitsCallers(headers));

/**
 * What an answer that is no success, and no refusal, says: one not of the form its description
 * names, or anything else, by its status alone.
 */
const failedAs = (service: Service, { status }: Answer): Said => {
  const named = { service: nameOf(service) };
  return status >= 200 && status < 300
    ? say("check.unexpected", named)
    : say("check.answered", { ...named, answer: statusSaid(status) });
};

/**
 * What a check's answer refuses, if anything. `unpaid` counts at once. The other two are a no that
 * can pass, so only a second counts (saidNo): `credential`, a status the service answers a key it
 * does not know with; `account`, a 403, or a 401 while the service says the sign-in itself works.
 */
const refusalIn = (
  service: Service,
  record: AccountRecord,
  answer: Answer,
  at: string
): "account" | "credential" | "unpaid" | undefined => {
  if (unknownCredential(service, answer.status)) {
    return "credential";
  }
  if (
    inTrouble(answer) ||
    ![401, 402, 403].includes(answer.status) ||
    !speaksForAccount(record, service, {
      at,
      on: Object.keys(onOf(record)),
      unpaid: answer.status === 402,
    })
  ) {
    return undefined;
  }
  return answer.status === 402 ? "unpaid" : "account";
};

/** When a service in trouble is asked again. */
const waitsOf = (service: Service): Waits =>
  readByOwner(service) ? OWNER_READ_WAITS : SERVICE_WAITS;

/** How long a check that costs something stands, however often it is asked for again. */
const COSTLY_STANDS_MS = 10 * 60_000;

/** Whether an account's costly check went through moments ago: another would only cost again. */
const justPaidFor = (service: Service, record: AccountRecord) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((at) => {
      const proved = provedAt(record, service);
      return (
        costsToProve(service) &&
        proved !== undefined &&
        record.last_error === undefined &&
        at - Date.parse(proved) < COSTLY_STANDS_MS
      );
    })
  );

/**
 * With no request to make, whether the credential can still be had. For a client that gets its own
 * tokens that is a call to the service, which gives it a new one now or refuses it; for a key, only
 * that the store still has it.
 */
const credentialAlone = Effect.fnUntraced(function* credentialAlone(
  service: Service,
  record: AccountRecord
) {
  const credentials = yield* Credentials;
  const held = yield* credentials.machineTokenOf(record);
  yield* credentials.token(service, record, held);
  return {
    body: null,
    content_type: null,
    credentialed: true,
    headers: {},
    status: 200,
  };
});

/**
 * The service said no to a check. One no can pass, so the first only sets a second look, minutes
 * later, and the second counts (nextNo): the account shows as refused, or its credential is over. The
 * time runs from the first, whatever came in between, unless something worked: then the next no is a
 * first again. Both are judged on the record as it is written, so a request that worked
 * meanwhile is not passed over.
 */
const saidNo = Effect.fnUntraced(function* saidNo(
  service: Service,
  record: AccountRecord,
  of: "account" | "credential",
  at: string
) {
  let counts = false;
  yield* saveCheck(record, (stored) => {
    const current = { ...stored, ...proofKept(stored, service) };
    const no = nextNo(current.first_no, of, at, service);
    const { first, second } = no;
    ({ counts } = no);
    const { last_error: failed, ...rest } = current;
    const noticed = {
      ...Struct.omit(rest, ["check_retry"]),
      first_no: first,
    };
    if (counts && of === "account") {
      return {
        ...noticed,
        checked_at: at,
        last_error: sayingOf(
          say("check.refused", { service: nameOf(service) })
        ),
      };
    }
    const looked = {
      ...noticed,
      check_retry: { attempts: 1, early: true, next: second, store: false },
      last_error:
        failed !== undefined && isRed(current)
          ? failed
          : sayingOf(say("check.first-no", { service: nameOf(service) })),
    };
    // Where a check costs something, the second look is one of the few connect makes by itself.
    const paid = paidFor(service, current, looked, at, {
      sent: true,
      unanswered: true,
    });
    return paid.check_retry === undefined
      ? paid
      : { ...paid, check_retry: looked.check_retry };
  });
  if (!counts || of === "account") {
    return "unreachable";
  }
  yield* (yield* Credentials).broken(
    service,
    record,
    say("credentials.key-refused", { service: nameOf(service) })
  );
  return "needs_sign_in";
});

/** Whether the last launch that said something of the account went without its program. */
const wentWithout = ({ last_error: failure }: AccountRecord) =>
  failure?.id === "check.launch-failed" ||
  failure?.id === "check.launch-downloading";

/** Why an account asks for another key when its own program did not take it at a launch. */
const LAUNCH_REFUSED = "check.launch-refused";

const refusedAtLaunch = ({ reason, status }: AccountRecord) =>
  status === "needs_sign_in" && reason?.id === LAUNCH_REFUSED;

/** The record with the version its program last started with, or with none: never the one before. */
const startedWith = (
  current: AccountRecord,
  program?: AccountRecord["program"]
): AccountRecord => {
  const rest = Struct.omit(current, ["program"]);
  return program === undefined ? rest : { ...rest, program };
};

/** The launch an answer is of; none where the browser asks for the program no more, or not yet. */
const launchIn = (said: Effect.Success<ReturnType<typeof latestLaunch>>) =>
  said?.said === "not_asked" || said?.said === "unasked" ? undefined : said;

/**
 * What the latest launch of a key's own program says of the account (browser-launch.ts). One that
 * says nothing takes nothing back: the last launch with the key still counts, and an account that
 * never had one waits for the next.
 */
const checkLaunch = Effect.fnUntraced(function* checkLaunch(
  service: Service,
  record: AccountRecord
) {
  const said = yield* latestLaunch(service, record);
  const isAsked = said?.said !== "not_asked";
  const launch = launchIn(said);
  const at = yield* now;
  // The program refused the key at a launch, and takes it now: its person sorted it out at the service,
  // as with a licence renewed under the same key. What else an account asks its person for, such as
  // for a key that is gone, no launch answers.
  if (record.status === "needs_sign_in") {
    if (launch?.said !== "took" || !refusedAtLaunch(record)) {
      return "needs_sign_in";
    }
    const back = yield* modifyAccount(record, (current) =>
      refusedAtLaunch(current) &&
      sameAccount(current, record) &&
      sameKey(current, record)
        ? Option.some({
            ...workedNow(
              startedWith(Struct.omit(current, ["reason"]), launch.program),
              service,
              launch.at
            ),
            checked_at: at,
            status: "connected" as const,
          })
        : Option.none()
    );
    if (Option.isSome(back)) {
      yield* announceConnected(suiteName(service), back.value.after, at);
    }
    return "connected";
  }
  if (launch?.said === "refused") {
    yield* (yield* Credentials).broken(
      service,
      record,
      say(LAUNCH_REFUSED, { service: nameOf(service) })
    );
    return "needs_sign_in";
  }
  // The browser runs without it now, or not at all, which its person should know: another program is
  // another device to every site. The key itself may be fine, so nothing is asked of them.
  if (launch?.said === "failed" || launch?.said === "downloading") {
    yield* saveCheck(record, (current) => ({
      ...withoutMisses(startedWith(current)),
      ...proofKept(current, service),
      checked_at: at,
      last_error: sayingOf(
        say(
          launch.said === "failed"
            ? "check.launch-failed"
            : "check.launch-downloading",
          { service: nameOf(service) }
        )
      ),
    }));
    return "unreachable";
  }
  if (launch?.said === "took") {
    yield* saveCheck(record, (current) => ({
      ...workedNow(
        withoutMisses(
          withNamedPlaceholder(startedWith(current, launch.program))
        ),
        service,
        launch.at
      ),
      checked_at: at,
    }));
    return "connected";
  }
  // No word of the key, but which version started last is over, or not known.
  const withStart = (current: AccountRecord) =>
    said === undefined ? current : startedWith(current);
  // What an earlier launch came to stands until one works, or until the browser asks for the program no
  // more: then nobody waits for its next start. Judged on the account as it is stored now, since another
  // check may have written it meanwhile.
  const stands = (current: AccountRecord) => isAsked && wentWithout(current);
  if (provedAt(record, service) !== undefined) {
    yield* saveCheck(record, (current) => ({
      ...Struct.omit(
        withStart(current),
        wentWithout(current) && !stands(current)
          ? ["check_retry", "last_error"]
          : ["check_retry"]
      ),
      checked_at: at,
    }));
    return stands(record) ? "unreachable" : "connected";
  }
  yield* saveCheck(record, (current) => {
    const checked = {
      ...Struct.omit(withStart(current), ["check_retry"]),
      checked_at: at,
    };
    return stands(current)
      ? checked
      : { ...checked, last_error: sayingOf(say("check.not-launched")) };
  });
  return "unreachable";
});

/**
 * Makes one real call to the service as this account: who is signed in, or the small read its
 * description names. Renews the token on the way when it is due.
 */
const askService = Effect.fn("connect.check")(function* askService(
  service: Service,
  record: AccountRecord,
  wake: Wake = "timer",
  /** Asked for by someone now, not by the schedule. */
  onDemand?: boolean
) {
  if (record.status === "needs_sign_in") {
    return "needs_sign_in";
  }
  if (onDemand === true && (yield* justPaidFor(service, record))) {
    return "connected";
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
  const request = provingRequest(service);
  // With nothing to ask, only that the key is still in the store can be told, which proves nothing.
  // The check's own request is judged as the identity check: a 4xx whose body names the token
  // refused is a 401 there.
  const answer = yield* (
    request === undefined
      ? credentialAlone(service, record)
      : sendAs(
          service,
          yield* beginObservation(record),
          request,
          undefined,
          [],
          undefined,
          "identity-check"
        )
  ).pipe(
    Effect.provideService(CheckingAccount, true),
    Effect.provideService(TokenUseNow, { for: "connect" }),
    Effect.result
  );
  const at = yield* now;
  if (answer._tag === "Failure") {
    const { failure } = answer;
    if (failure._tag === "SignInRequired") {
      // A blocked site or a service that is off refuses without changing the account. Written as
      // what this check came to, it waits for the next round: untold, every tick would try again
      // and refresh the page.
      yield* noted(service, record, fromSaid(failure), at, wake, undefined);
      return "needs_sign_in";
    }
    // The failures connect raised itself pass on their words; anything else is said by its kind.
    yield* noted(
      service,
      record,
      failure._tag === "ServiceUnavailable" || failure._tag === "RequestRefused"
        ? fromSaid(failure)
        : kindSaid(failure._tag),
      at,
      wake,
      failure._tag === "ServiceUnavailable" &&
        sayingOf(fromSaid(failure)).id !== READ_DENIED
        ? waitsOf(service)
        : undefined
    );
    return "unreachable";
  }
  // A 403 by itself can mean missing permission. A declared token refusal was
  // already judged as a 401 and handled by sendAs.
  const refusal = refusalIn(service, record, answer.success, at);
  if (refusal === "account" || refusal === "credential") {
    return yield* saidNo(service, record, refusal, at);
  }
  if (refusal === "unpaid" || !wentThrough(service, answer.success)) {
    yield* noted(
      service,
      record,
      refusal === "unpaid"
        ? say("check.unpaid", { service: nameOf(service) })
        : failedAs(service, answer.success),
      at,
      wake,
      inTrouble(answer.success) ? waitsOf(service) : undefined
    );
    return "unreachable";
  }
  yield* saveCheck(record, (current) => {
    const email = emailIn(service, current.identity.id, answer.success);
    // A placeholder identity still named as a link once started is named as the account now.
    const known = withoutMisses(withNamedPlaceholder(current));
    const checked = {
      ...known,
      checked_at: at,
      identity:
        email === undefined ? known.identity : { ...known.identity, email },
    };
    if (canProve(service)) {
      return workedNow(checked, service, at);
    }
    // Nothing was asked of the service, so a first no it gave a request stands (api.ts's saidNoTo).
    const { first_no: first } = current;
    return first?.of === "account" || first?.of === "credential"
      ? { ...checked, first_no: first }
      : checked;
  });
  if (asksKeyEnd(service)) {
    // The check is over, and shown. When the key ends is one more question, which may take a while.
    // Only a service that says who a key is for is asked it, so never after a check that costs.
    yield* rereadPages;
    yield* noteKeyEnd(service, record);
  }
  return "connected";
});

/** Checks an account now: at its service, or for a key its own program checks, by the latest launch. */
export const checkAccount = (
  service: Service,
  record: AccountRecord,
  wake: Wake = "timer",
  /** Asked for by someone now, not by the schedule. */
  onDemand?: boolean
) =>
  launchCheckOf(service) === undefined
    ? askService(service, record, wake, onDemand)
    : checkLaunch(service, record);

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
      : Struct.omit(known, [
          "reason",
          ...MISSES,
          "overruled_at",
          "proved_at",
          "used_at",
        ])),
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
  // suite's sign-in changed, Amazon refused a renewed token) would come back on its own. Signing in
  // again is how it comes back.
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
  // Made by a person's own press alone, never from what the store holds.
  if (isForAgents(owner.service)) {
    return;
  }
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
  // doing (a sign-in finished, a removal), and theirs stands.
  const current = yield* storedAccount(trial);
  const untouched =
    known === undefined
      ? Option.isNone(current)
      : Option.isSome(current) && current.value.status === "needs_sign_in";
  if (Option.isNone(identity) || !untouched) {
    return;
  }
  const record = {
    ...trial,
    checked_at: at,
    identity: identity.value,
    proved_at: at,
  };
  // Written only as it was found: made only while there is none, connected again only while it
  // is the same account and still waits for a person.
  const written =
    known === undefined
      ? yield* createUnlessTaken(withNewAccountId(record))
      : Option.isSome(
          yield* modifyAccount(record, (stored) =>
            stored.status === "needs_sign_in" &&
            stored.account_id === known.account_id
              ? Option.some(keepingGiven(record, stored))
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
        const service = pickService(bestToProve(members), record);
        if (Option.isNone(service) || !identityBound(service.value, record)) {
          return;
        }
        const trial = {
          ...Struct.omit(record, ["reason"]),
          status: "connected" as const,
        };
        const shown = yield* credentials.trial(service.value, trial).pipe(
          Effect.flatMap((token) =>
            whoIs(service.value, token, trial.client_id).pipe(
              Effect.flatMap(
                Option.match({
                  onNone: () => tryProof(service.value, token, trial.client_id),
                  onSome: (who) =>
                    Effect.succeed(
                      who.identity?.id === record.identity.id
                        ? ("proved" as const)
                        : ("refused" as const)
                    ),
                })
              )
            )
          ),
          Effect.orElseSucceed(() => "refused" as const)
        );
        if (shown === "refused") {
          return;
        }
        const at = yield* now;
        // Built on the account as it is stored when written, and only while it still waits for
        // this key: nothing written meanwhile, an input given among it, is put back as it was. What
        // is for one person goes: this is another key, whoever the service says it belongs to.
        const revived = yield* modifyAccount(record, (current) => {
          if (
            current.status !== "needs_sign_in" ||
            current.secret !== reference ||
            !sameAccount(current, record)
          ) {
            return Option.none();
          }
          const back: AccountRecord = {
            ...Struct.omit(current, [
              "program",
              "reason",
              ...MISSES,
              "proved_at",
              "key_worked_at",
              "overruled_at",
              "used_at",
            ]),
            checked_at: at,
            status: "connected",
          };
          // One that did not say either way is connected, and checked again soon.
          return Option.some(
            withoutTheirs(
              shown === "proved" ? workedNow(back, service.value, at) : back
            )
          );
        }).pipe(
          Effect.tap((written) =>
            Option.isSome(written)
              ? letGoOfTheirs(written.value.before)
              : Effect.void
          ),
          // Not between a value being given for one person and the account saying so.
          whileHeld(record.service)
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

// A timer, a successful read and the daily check can coincide. Read the records
// inside the permit so a second round sees what the first already settled.
const rounds = Semaphore.makeUnsafe(1);

type Round = "due" | "force" | Wake;

/** Whether nothing has proved this account yet, and nothing was tried: it is checked at once. */
const neverTried = (record: AccountRecord, service: Service | undefined) =>
  service !== undefined &&
  canProve(service) &&
  record.last_error === undefined &&
  record.check_retry === undefined &&
  provedAt(record, service) === undefined;

// The accounts asked at their service since connect started.
const checkedSinceStart = new Set<string>();

/**
 * Whether an account has an error from before this start and no proof: an error an earlier connect,
 * or its worker before it said what a check is, left says nothing of today. It is checked once.
 */
const unprovedSinceStart = (record: AccountRecord) =>
  record.proved_at === undefined &&
  record.last_error !== undefined &&
  !checkedSinceStart.has(keyOf(record.service, record.account));

/** The service of its suite an account is checked at: the best to prove it at that it has on. */
const checkedAt = (members: readonly Service[], record: AccountRecord) =>
  pickService(bestToProve(members), record);

/**
 * Whether a check that costs something is made by itself: once for an account nothing ever showed to
 * work, and again only while its service has not answered. Using the account says the rest.
 */
const paidDue = (
  record: AccountRecord,
  service: Service,
  at: number,
  wake: Wake
) => {
  const { check_retry: retry, paid_checks: made = 0 } = record;
  if (provedAt(record, service) !== undefined || made > MOST_PAID_AGAIN) {
    return false;
  }
  // A start is no reason to pay sooner.
  return retry === undefined
    ? made === 0 && !refusesAccount(record)
    : retryDue(retry, at, wake === "start" ? "timer" : wake);
};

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
  const service = Option.getOrUndefined(checkedAt(members, record));
  const wake = round === "force" || round === "due" ? "timer" : round;
  if (service !== undefined && costsToProve(service)) {
    return paidDue(record, service, at, wake);
  }
  // The browser may have started with the key a moment ago, and asking it costs nothing.
  if (service !== undefined && launchCheckOf(service) !== undefined) {
    return true;
  }
  if (
    unprovedSinceStart(record) &&
    service !== undefined &&
    canProve(service)
  ) {
    return true;
  }
  if (record.check_retry !== undefined) {
    return retryDue(record.check_retry, at, wake);
  }
  if (neverTried(record, service)) {
    return true;
  }
  // One shown as an error may be fine again, and the person is looking: it is asked about sooner.
  const every = isRed(record)
    ? Math.min(hours * 3_600_000, RED_AGAIN_MS)
    : hours * 3_600_000;
  return (round === "force" || round === "due") && age >= every;
};

/** A forced round takes every account but one whose check costs something, which only a person asks for. */
const takesForced = (members: readonly Service[], record: AccountRecord) =>
  !Option.exists(checkedAt(members, record), costsToProve);

// Accounts being checked now. A first check and a round that meet at one account make one call.
const checking = new Set<string>();

/** Does what checks an account unless it is being checked: then there is nothing to say of this one. */
const unlessChecking = <A, E, R>(
  record: AccountRecord,
  service: Service,
  check: Effect.Effect<A, E, R>
) => {
  const name = keyOf(record.service, record.account);
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      if (checking.has(name)) {
        return false;
      }
      checking.add(name);
      if (canProve(service)) {
        checkedSinceStart.add(name);
      }
      return true;
    }),
    (mine) => (mine ? check.pipe(Effect.map(Option.some)) : Effect.succeedNone),
    (mine) =>
      Effect.sync(() => {
        if (mine) {
          checking.delete(name);
        }
      })
  );
};

const checkOnce = (
  service: Service,
  record: AccountRecord,
  wake: Wake,
  onDemand?: boolean
) =>
  unlessChecking(
    record,
    service,
    checkAccount(service, record, wake, onDemand)
  );

/** The least time between two checks that a request's refusal asks for. */
const ASKED_AGAIN_MS = 60_000;

/**
 * Whether a request's refusal may have its account checked now: not while a check that was not
 * answered waits to be made again, nor just after any other, nor sooner than the schedule would where
 * the account shows as an error, or where only its owner reads the key.
 */
const mayAsk = (
  record: AccountRecord,
  members: readonly Service[],
  at: number
) => {
  const age =
    record.checked_at === undefined
      ? Infinity
      : at - Date.parse(record.checked_at);
  if (members.some(readByOwner) && age < OWNER_READ_FLOOR_HOURS * 3_600_000) {
    return false;
  }
  return record.check_retry === undefined
    ? age >= (isRed(record) ? RED_AGAIN_MS : ASKED_AGAIN_MS)
    : retryDue(record.check_retry, at, "timer");
};

/**
 * Before a request's 401 ends a key: asks the check of its suite, one at a time for an account, and
 * answers whether the key is over. That check is written as any other is, so one that works takes the
 * refusal back, and one that is refused with a 403 or not answered ends nothing.
 */
const endedByCheck = Effect.fn("connect.checkRefused")(function* endedByCheck(
  record: AccountRecord
) {
  const members = yield* membersOf(record.service);
  const service = Option.getOrUndefined(checkedAt(members, record));
  const stored = storedAccount(record).pipe(Effect.map(Option.getOrUndefined));
  if (service !== undefined) {
    const made = yield* unlessChecking(
      record,
      service,
      Effect.gen(function* asks() {
        // Read once no other check is being made: what that one came to is in it.
        const current = yield* stored;
        const at = yield* Clock.currentTimeMillis;
        if (
          current?.status !== "connected" ||
          !sameAccount(current, record) ||
          !sameKey(current, record) ||
          !mayAsk(current, members, at)
        ) {
          return false;
        }
        yield* checkAccount(service, current);
        return true;
      })
    );
    if (Option.contains(made, true)) {
      yield* rereadPages;
    }
  }
  return (yield* stored)?.status === "needs_sign_in";
});
asksSuiteWith(endedByCheck);

/** One account's check, asked for now, at the service of its suite that is best to ask. */
export const checkNow = Effect.fn("connect.checkNow")(function* checkNow(
  record: AccountRecord
) {
  const service = checkedAt(yield* membersOf(record.service), record);
  if (Option.isNone(service)) {
    return Option.none<Checked>();
  }
  const checked = yield* checkOnce(service.value, record, "timer", true);
  if (Option.contains(checked, "connected")) {
    // Who is signed in is answered whether or not its services' APIs are switched on.
    yield* askApisOf(record, "all");
  }
  return checked;
});

/**
 * The first check of an account just connected, unless something proved it meanwhile. Or the next one
 * of an account shown as an error, once what it lacked was given or its person signed in anew. One whose key
 * only its owner reads waits for its own schedule, as every check connect makes of it does. Whether
 * a check was made.
 */
export const checkFirst = Effect.fn("connect.checkFirst")(function* checkFirst(
  named: Named
) {
  const [found, members] = yield* Effect.all([
    storedAccount(named),
    membersOf(named.service),
  ]);
  const record = Option.getOrUndefined(found);
  if (record?.status !== "connected" || members.some(readByOwner)) {
    return false;
  }
  const service = Option.getOrUndefined(checkedAt(members, record));
  if (
    service === undefined ||
    service.auth.type === "web_session" ||
    !(neverTried(record, service) || (isRed(record) && !costsToProve(service)))
  ) {
    return false;
  }
  return Option.isSome(yield* checkOnce(service, record, "timer"));
});

const sweep = Effect.fnUntraced(function* sweep(round: Round) {
  const { check_every_hours: hours } = yield* settings.get;
  const at = yield* Clock.currentTimeMillis;
  const ordinary = round === "force" || round === "due";
  if (round === "start") {
    checkedSinceStart.clear();
  }
  const every = yield* accountsOf();
  // One whose key its own program refused may be fine again, which only the next launch says.
  const mayComeBack = (record: AccountRecord) =>
    ordinary && refusedAtLaunch(record);
  const known = every.some(
    (record) => record.status === "connected" || mayComeBack(record)
  )
    ? yield* services.list
    : [];
  const launched = new Set(
    known
      .filter((service) => launchCheckOf(service) !== undefined)
      .map((service) => suiteOf(service))
  );
  const records = every.filter(
    (record) =>
      (mayComeBack(record) && launched.has(record.service)) ||
      (record.status === "connected" &&
        (ordinary ||
          record.check_retry !== undefined ||
          (record.proved_at === undefined && record.last_error === undefined) ||
          unprovedSinceStart(record)))
  );
  // A web account's session is web-sessions' to check and renew; its list keeps the record.
  const web = new Set(
    known
      .filter((service) => service.auth.type === "web_session")
      .map((service) => service.suite?.id ?? service.id)
  );
  const queue = records
    .filter((record) => !web.has(record.service))
    .map((record) => {
      const members = known.filter(
        (member) => (member.suite?.id ?? member.id) === record.service
      );
      const service = Option.getOrUndefined(checkedAt(members, record));
      return { members, record, service };
    });
  // Those nothing shows to work go first, one never tried before one that failed: until its check,
  // such an account does not show as connected. After an update that is every account whose service
  // never said who is signed in.
  const place = ({ record, service }: (typeof queue)[number]) => {
    if (provedAt(record, service) !== undefined) {
      return 2;
    }
    return neverTried(record, service) ? 0 : 1;
  };
  /** The place of the last account checked that open pages were not told of. */
  let untold: number | undefined;
  // One account at a time, even when all of them missed the same check.
  const results = yield* Effect.forEach(
    queue.toSorted((a, b) => place(a) - place(b)),
    Effect.fnUntraced(function* checkDue(each) {
      const { members, record, service } = each;
      // A forced check reaches the accounts of a key only its owner reads only for that owner.
      if (
        !(
          due(record, members, at, hours, round) ||
          (round === "force" &&
            takesForced(members, record) &&
            // Not knowing who forced it leaves that account to its own time, not the round undone.
            (yield* mayUseKeyOf(members).pipe(
              sayingChanges("telling who forced a check", { say: "kind" }),
              Effect.catchCause(() => Effect.succeed(false))
            )))
        )
      ) {
        return [];
      }
      // The service may have been removed. Leave its retry for registration,
      // without notifying the page of a check that never ran.
      if (!ordinary && service === undefined) {
        return [];
      }
      // The rest of a long round may take minutes: an open page shows the ones before it now.
      if (untold !== undefined && untold < place(each)) {
        yield* rereadPages;
      }
      untold = place(each);
      const result =
        service === undefined
          ? Option.some<Checked>("unreachable")
          : yield* checkOnce(
              service,
              record,
              round === "store" ? "store" : "timer"
            );
      // Whoever asks for a round is told of no sign-in for agents: its account's row says it.
      return isForAgents(record.service)
        ? []
        : Option.toArray(result).map(
            (outcome) =>
              [keyOf(record.service, record.account), outcome] as const
          );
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
