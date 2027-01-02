// The functions other workers and agents call. Each puts what it learns on its wide event: the
// service, the account by its name, the outcome. Never a token.
import { Clock, Effect, Option, Struct } from "effect";
import {
  appCaller,
  callerIs,
  EvlogLogger,
  implement,
  saidOnce,
} from "iii-effect";

import { accountsFor } from "./accounts-for.ts";
import {
  accountAt,
  accountFor,
  keyOf,
  keyWorked,
  accountIdOf,
  accountsOf,
  Announce,
  calledOf,
  callNames,
  deleteAccount,
  findAccount,
  findSuite,
  giveTitle,
  leaveTitle,
  missingAccount,
  modifyAccount,
  now,
  publicAccount,
  publicUrl,
  readStoredAccount,
  sameAccount,
  serviceFor,
  services,
  setDefault,
  signInUrl,
  someoneElses,
  suiteName,
  suiteOf,
  updateAccount,
  suiteOfAccounts,
  whileNaming,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { dropAgentsOf, sweepAgents } from "./agents-account.ts";
import { sweepAgentsWays, unclaimedWays } from "./agents-way-left.ts";
import { withAgentsTools } from "./agents-way-list.ts";
import { forgetAgentsWay, keptWayOf, mayNeedApi } from "./agents-way.ts";
import { AmazonSignIns } from "./amazon-sign-in.ts";
import { storeFor } from "./amazon-sites.ts";
import { agentsSuiteOf, sharesApp } from "./apart.ts";
import { heedApi } from "./api-states.ts";
import { sendAs, whyNotList } from "./api.ts";
import type { ApiResponse } from "./api.ts";
import { oneInApp } from "./app-lock.ts";
import { Attempts } from "./attempts.ts";
import { isBeingRemoved, whileBeingRemoved } from "./being-removed.ts";
import { checkAll, checkNow } from "./check.ts";
import { keepChoice } from "./choice-on-remove.ts";
import { listedConsole } from "./consoles.ts";
import {
  accountChanged,
  accountsFromVault,
  attemptEnded,
  signInEnded,
  checkAccount,
  checkAccounts,
  getAccount,
  labelAccount,
  listAccounts,
  isAmazon,
  isGitHubCli,
  isServiceAccount,
  NameTaken,
  removeAccount,
  renameAccount,
  request,
  requestSecret,
  setDefaultAccount,
  signIn,
} from "./contracts.ts";
import type { Discovered, Service, ServiceAccountRow } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { defaultCopies, withDelivery, ownCopies } from "./declared-active.ts";
import { DeclaredAttempts } from "./declared-attempts.ts";
import { reconcileReviews, syncDeclared } from "./declared-copies.ts";
import { startsOnPageOnly } from "./declared-gate.ts";
import { usesOf, voidUse } from "./declared-in-use.ts";
import type { UseSaid } from "./declared-in-use.ts";
import { takeOverKept } from "./declared-takeover.ts";
import { deliverAll } from "./deliver.ts";
import { answeredWithItems } from "./discovered-answers.ts";
import { sendToTarget } from "./discovered.ts";
import {
  fromSaid,
  requestRefused,
  signInFailed,
  unavailable,
} from "./failures.ts";
import { saidBlanked } from "./file-answers.ts";
import { GitHubTokens } from "./github-tokens.ts";
import { REDIRECTS } from "./http-redirects.ts";
import { lookThroughInputs } from "./input-over.ts";
import { isPast } from "./inputs-ahead.ts";
import { forgetInputs } from "./inputs.ts";
import { endKey, markLeaving, sweepLeaving } from "./kept-keys.ts";
import { renewKeys, settleRenewals } from "./key-renewal.ts";
import { tellLowLimits } from "./limit-notices.ts";
import { beginObservation, observeAnswer } from "./limits.ts";
import { whyNotMedia } from "./media.ts";
import { forgetTold, tellPerson } from "./notices.ts";
import { Operator } from "./operator.ts";
import { isOwnLabel } from "./own-label.ts";
import { agentsOn, isOwnId, seeingOwn } from "./own-services.ts";
import { ownerOnlyWhenReadByOwner } from "./owner-only.ts";
import { rereadConnections, rereadPages } from "./pages-reread.ts";
import { shownTemplate } from "./path-template.ts";
import { ownPlace } from "./place.ts";
import { heedsUse } from "./proof.ts";
import { sweepRefusals } from "./refused-registrations.ts";
import { doneFirst } from "./removal-first.ts";
import { nameOf, say, sayingOf } from "./said.ts";
import { wrongDoor } from "./secret-answers.ts";
import { serviceForRequest, whyNotSent } from "./service-for-request.ts";
import { Roles, sendSigned } from "./signed.ts";
import { atSite } from "./sites.ts";
import { findForStart } from "./start-service.ts";
import { eventIdOf } from "./status-id.ts";
import { accountForRead, accountsIncludingSteps } from "./steps-accounts.ts";
import { stepServices } from "./steps-records.ts";
import { WORKER } from "./token-store.ts";
import { TokenUseNow, withAgentsWay } from "./token-use.ts";
import type { TokenUse } from "./token-use.ts";
import { noteEveryToolsOff } from "./tools-off.ts";
import { DELETING_COPIES, sweepVaultCopies } from "./vault-copies.ts";
import { isWatchRequest } from "./watch-requests.ts";
import { keptSignIns } from "./web-kept.ts";
import { appAccounts, changingAccount, requireUnlinked } from "./web-links.ts";
import { openSignIns } from "./web-open.ts";
import { syncWebSessions } from "./web-reconcile.ts";
import {
  deleteLeftSessions,
  deleteWebSessions,
  forgetAtWebSessions,
  sitesOf,
} from "./web-session-custody.ts";

/** The account of a service's suite a call means, and the service at its address; on the wide event. */
const resolve = Effect.fnUntraced(function* resolve(
  found: Service,
  account: string | undefined
) {
  const record = yield* findAccount(suiteOf(found), account, found.id, found);
  const log = yield* EvlogLogger;
  log.set({ connect: { account: record.account, service: found.id } });
  // At the account's own address, for a service that has one per account.
  return { record, service: atSite(found, record.site, record.region) };
});

/**
 * The account a call about accounts means: of a suite, named by the suite or by any of its
 * services. Answers the suite and a service to name it by.
 */
export const resolveAccount = Effect.fnUntraced(
  function* resolveAccount(input: {
    readonly service: string;
    readonly account?: string;
  }) {
    const { service, suite } = yield* suiteOfAccounts(input.service);
    const record = yield* findAccount(suite, input.account, service.id);
    const log = yield* EvlogLogger;
    log.set({ connect: { account: record.account, service: suite } });
    return { name: suiteName(service), record, service, suite };
  }
);

const NO_USES: Effect.Success<ReturnType<typeof usesOf>> = new Map();

/** A row with what its page is told of the worker the account's copy is for. */
const withUse = (
  row: ServiceAccountRow,
  use: UseSaid | undefined
): ServiceAccountRow => {
  if (use === undefined) {
    return row;
  }
  const { by, service, state } = use;
  if (state === "unused") {
    return { ...row, not_used_by: by, not_used_service: service };
  }
  if (state === "checking") {
    return { ...row, use_checking: true };
  }
  return state === "missing" ? { ...row, use_missing: true } : row;
};

/** A row with what its page is told of a copy of the account's own that isn't there. */
const withCopy = (
  row: ServiceAccountRow,
  stands: "late" | "waits" | undefined
): ServiceAccountRow => {
  if (stands === "late") {
    return { ...row, delivery_pending: true };
  }
  // One found unused stays an error while its new copy is tried.
  return stands === undefined || row.not_used_by !== undefined
    ? row
    : { ...row, use_checking: true };
};

/**
 * A row with the id a choice is made by. An account that lost its own gets another here, or the
 * person could not choose for it: only while the name is still the account's the row is of.
 */
const withId = (row: ServiceAccountRow) =>
  row.account_id !== undefined || agentsSuiteOf(row.service) === undefined
    ? Effect.succeed(row)
    : accountAt(row.service, row.account).pipe(
        Effect.map(({ account_id, connected_at }) =>
          account_id === undefined || connected_at !== row.connected_at
            ? row
            : { ...row, account_id }
        ),
        // The store may not answer just now: the rest of the list is right all the same.
        Effect.catchCause(() => Effect.succeed(row))
      );

const withChoice = (
  given: ServiceAccountRow,
  enabled: boolean,
  unclaimed: typeof unclaimedWays
) =>
  Effect.gen(function* listChoice() {
    const row = yield* withId(given);
    if (row.account_id === undefined) {
      // One without an id, where a choice may be kept: the page says so, and reads the list again.
      return agentsSuiteOf(row.service) !== undefined &&
        (enabled || (yield* mayNeedApi))
        ? { ...row, agents_way: "unknown" as const }
        : row;
    }
    const agents_way = yield* keptWayOf(row, unclaimed).pipe(
      Effect.orElseSucceed(() => "unknown" as const)
    );
    if (agents_way !== undefined) {
      // Which turning off is in the list, and how to find the account again, is connect's own.
      return {
        ...row,
        agents_way:
          agents_way === "unknown"
            ? agents_way
            : Struct.omit(agents_way, [
                "connected_at",
                "identity",
                "off_listed",
              ]),
      };
    }
    return enabled ? row : Struct.omit(row, ["account_id"]);
  });

export const listAccountsLive = implement(listAccounts, (input) =>
  Effect.gen(function* listAccountsHandler() {
    const log = yield* EvlogLogger;
    const onPage = yield* callerIs(appCaller(WORKER));
    const listing = accountsFor(input.service);
    const {
      rows: records,
      stored,
      registered,
    } = yield* onPage ? seeingOwn(listing) : listing;
    const wanted = records.filter(
      (record) =>
        input.needs_person !== true || record.status === "needs_sign_in"
    );
    log.set({ connect: { accounts: wanted.length, service: input.service } });
    const rows =
      input.delivery === false ? wanted : yield* withDelivery(wanted);
    if (!onPage) {
      return { accounts: rows };
    }
    // What a row says of the worker its copy is for is the page's alone, and asked for it alone.
    const enabled = yield* agentsOn;
    const toolsFor = withAgentsTools(stored, enabled);
    // Only accounts without a choice need this scan. Share it within this list alone.
    const unclaimed = yield* Effect.cached(unclaimedWays);
    const [uses, waiting, pageRows] = yield* Effect.all(
      [
        input.delivery === false ? Effect.succeed(NO_USES) : usesOf(rows),
        ownCopies(input.delivery === false ? [] : stored),
        Effect.forEach(
          rows,
          (row) =>
            isServiceAccount(row)
              ? withChoice(row, enabled, unclaimed).pipe(Effect.map(toolsFor))
              : Effect.succeed(row),
          { concurrency: 8 }
        ),
      ],
      { concurrency: "unbounded" }
    );
    const millis = yield* Clock.currentTimeMillis;
    const open = openSignIns(stored, millis);
    const kept = keptSignIns(stored, millis);
    const apps = appAccounts(stored, registered);
    const at_now = new Date(millis).toISOString();
    // Only the page knows whom an input is for and which names came from emails.
    const forPage = new Map(
      stored.map((record) => {
        const ahead = (record.inputs_ahead ?? [])
          .filter(({ until }) => !isPast(until, at_now))
          .map((entry) => Struct.omit(entry, ["key"]));
        return [
          keyOf(record.service, record.account),
          {
            ...Struct.pick(record, ["from_email"]),
            ...(ahead.length > 0 && { inputs_ahead: ahead }),
          },
        ] as const;
      })
    );
    return {
      accounts: pageRows.map((row) => {
        if (!isServiceAccount(row)) {
          return row;
        }
        const at = `${row.service}/${row.account}` as const;
        const signingIn = open.get(at);
        const keptSignIn = kept.get(at);
        const app = apps.get(at);
        const linked = app === undefined ? row : { ...row, app_account: app };
        const key = keyOf(row.service, row.account);
        const details = { ...linked, ...forPage.get(key) };
        const used = withCopy(
          withUse(details, uses.get(key)),
          waiting.get(key)
        );
        const waits =
          signingIn === undefined ? used : { ...used, signing_in: signingIn };
        return keptSignIn === undefined
          ? waits
          : { ...waits, kept_sign_in: keptSignIn };
      }),
    };
  })
);

export const accountsFromVaultLive = implement(accountsFromVault, () =>
  Effect.gen(function* fromVault() {
    const accounts = (yield* accountsOf()).flatMap(
      ({ account, from_vault: from, service }) =>
        from === undefined ? [] : [{ account, item: from.item, service }]
    );
    (yield* EvlogLogger).set({ connect: { from_vault: accounts.length } });
    return { accounts };
  })
);

export const signInLive = implement(signIn, (input) =>
  Effect.gen(function* signInHandler() {
    const log = yield* EvlogLogger;
    const found = findForStart(input.service);
    // Who asks is looked up only for connect's own service: the engine may take a while to say.
    const service = yield* isOwnId(input.service) &&
    (yield* callerIs(appCaller(WORKER)))
      ? seeingOwn(found)
      : found;
    const account = yield* accountFor(suiteOf(service), input.account);
    log.set({ connect: { account, service: service.id } });
    // Its row shows a code (code-sign-in.ts); no link leads anywhere.
    if (isGitHubCli(service)) {
      return yield* signInFailed(
        "not_set_up",
        say("declared.start-in-console", { service: nameOf(service) })
      );
    }
    // A sign-in that ends in writing a declared copy begins only here, for connect's own page:
    // its link carries an id the page alone was given, and nothing else.
    // Refused for anyone but connect's page (appCaller: the worker itself or a console page),
    // as callers: "app" refuses: a link anyone else asked for would start a declared write.
    const declared = yield* startsOnPageOnly(service);
    if (declared && !(yield* callerIs(appCaller(WORKER)))) {
      return yield* signInFailed(
        "not_set_up",
        say("declared.start-in-console", { service: nameOf(service) })
      );
    }
    const attempts = yield* Attempts;
    const console = listedConsole((yield* Operator).consoles, input.console);
    if (declared) {
      const attempt = yield* (yield* DeclaredAttempts).begin({
        clientRef: input.client_ref,
        account,
        named: input.account !== undefined,
        renew: input.again === true,
        service: service.id,
      });
      return {
        account,
        service: service.id,
        attempt: yield* attempts.link(service.id, account, attempt, console),
        url: `${yield* publicUrl}/connect/start?attempt=${attempt}`,
      };
    }
    const attempt = yield* attempts.link(
      service.id,
      account,
      undefined,
      console
    );
    // A name the caller gave is the person's: the account keeps it as chosen once signed in.
    const url = signInUrl(
      yield* publicUrl,
      service.id,
      account,
      input.site,
      input.account !== undefined,
      input.again === true,
      input.region,
      input.client_ref
    );
    return {
      account,
      attempt,
      service: service.id,
      url: url === "" ? "" : `${url}&track=${attempt}`,
    };
  })
);

export const checkAccountLive = implement(checkAccount, (input) =>
  Effect.gen(function* checkAccountHandler() {
    const log = yield* EvlogLogger;
    // A check sends with the account's key and may renew it: for a service only its owner reads,
    // only its owner asks, before any account is read.
    yield* ownerOnlyWhenReadByOwner((yield* findSuite(input.service)).service);
    const { record, suite } = yield* resolveAccount(input);
    const service = yield* serviceFor(record);
    // A web account's session is web-sessions' to check; its list keeps this record current.
    if (Option.isSome(service) && service.value.auth.type !== "web_session") {
      const result = Option.getOrElse(
        yield* checkNow(record),
        () => "already_checking" as const
      );
      log.set({ connect: { result } });
      const isPage = yield* callerIs(appCaller(WORKER));
      const checked = yield* accountAt(suite, record.account);
      if (isPage && (yield* ownCopies([checked])).size > 0) {
        yield* syncDeclared().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "its declared copy was not handed over; the next check tries again",
              cause
            )
          )
        );
      }
      // Only the page's row says what came of it, so nobody else has the worker asked or waits for it.
      yield* voidUse(suite, record.account, isPage);
    }
    return yield* publicAccount(yield* accountAt(suite, record.account));
  })
);

export const checkAccountsLive = implement(checkAccounts, (input) =>
  Effect.gen(function* checkAccountsHandler() {
    const log = yield* EvlogLogger;
    yield* sweepRefusals;
    yield* sweepAgents;
    yield* sweepAgentsWays;
    yield* noteEveryToolsOff;
    // Before the checks, which would say of a key lost at its renewal only that it is refused.
    yield* settleRenewals;
    // Before the checks, which then say at once whether a key taken over works.
    yield* takeOverKept();
    const result = yield* seeingOwn(checkAll(input.force === true));
    // A key renewed now is delivered and copied below.
    yield* renewKeys;
    // Stock workers read their credential themselves: keep each delivered one current.
    yield* deliverAll();
    // The copies whoever runs the engine declared: kept current, or taken back.
    yield* syncDeclared();
    // Copies of vault keys nobody used, on their own: what stops them stops nothing else here.
    yield* sweepVaultCopies.pipe(saidOnce(DELETING_COPIES));
    yield* syncWebSessions;
    // An open page reads its rows, and what stops a sign-in, again after every round, whatever it
    // found. It is told by a call of its own: the schedule gives a round up after 30 seconds, and
    // then tells nobody who observes this function that it ran.
    yield* rereadPages;
    yield* rereadConnections;
    yield* sweepLeaving;
    yield* lookThroughInputs;
    const known = yield* services.list;
    const steps = yield* stepServices.list;
    const told = yield* tellPerson((id) => {
      const member = known.find((service) => suiteOf(service) === id);
      return member === undefined
        ? (steps.find((step) => step.id === id)?.name ?? id)
        : suiteName(member);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("the person was not told this round", cause).pipe(
          Effect.as(0)
        )
      )
    );
    const low = yield* tellLowLimits(
      (id) => known.find((service) => service.id === id)?.name ?? id
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("limits running low were not looked at", cause).pipe(
          Effect.as(0)
        )
      )
    );
    log.set({ connect: { ...result, told, told_limits: low } });
    return result;
  })
);

export const setDefaultAccountLive = implement(setDefaultAccount, (input) =>
  Effect.gen(function* setDefaultHandler() {
    const { record, suite } = yield* resolveAccount(input);
    yield* setDefault(suite, record.account);
    yield* reconcileReviews(suite, true);
    return { account: record.account, service: suite };
  })
);

export const labelAccountLive = implement(labelAccount, (input) =>
  Effect.gen(function* labelAccountHandler() {
    const { record, suite } = yield* resolveAccount(input);
    const labels = [...new Set(input.labels)].toSorted();
    yield* updateAccount(record, (current) => ({ ...current, labels }));
    const log = yield* EvlogLogger;
    log.set({ connect: { labels } });
    return yield* publicAccount(yield* accountAt(suite, record.account));
  })
);

/**
 * Takes back what connect handed on for an account or a service it no longer has on: what it
 * delivered to another worker, and a declared copy of its credential. Now, not at the next check.
 */
export const takeBackHandedOn = Effect.gen(function* takeBackHandedOn() {
  yield* deliverAll().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "its deliveries were not taken back yet; the next check does",
        cause
      )
    )
  );
  yield* syncDeclared().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "its declared copies were not taken back yet; the next check does",
        cause
      )
    )
  );
});

/** Tells the page and whoever observes that an account is gone. */
export const announceRemoved = Effect.fnUntraced(function* announceRemoved(
  name: string,
  suite: string,
  record: AccountRecord
) {
  yield* (yield* Announce).send({
    account: record.account,
    at: yield* now,
    event_id: eventIdOf(record, "removed"),
    message: `${name} (${calledOf(record)}) was removed.`,
    service: suite,
    status: "removed",
  });
});

/**
 * Removes an account, for whoever holds the lock of its suite already (changingAccount). One that
 * holds more locks than that takes back what was handed on itself, once it let go of them.
 */
export const removeHeld = (
  input: typeof removeAccount.input.Type,
  takesBack: typeof takeBackHandedOn | typeof Effect.void = takeBackHandedOn
) =>
  Effect.gen(function* removing() {
    const log = yield* EvlogLogger;
    const { name, record, service, suite } = yield* resolveAccount(input);
    yield* requireUnlinked(record);
    // The sites of a web account's suite; none for any other account, which skips every step here.
    const sites = yield* sitesOf(suite);
    // A web account's session goes first, and nothing else goes when it cannot: a session that
    // outlived its account would come back when the name is used again.
    yield* deleteWebSessions(sites, record.account).pipe(
      // Marked, and no longer placed: web-sessions' list connects it again only after a new
      // sign-in, so the mark stays until the person removes it or signs in.
      // The failure is connect's own (web-session-custody.ts), in its words.
      Effect.tapError((failure) =>
        modifyAccount(record, ({ web_session_at: _placed, ...current }) =>
          Option.some({
            ...current,
            reason: sayingOf(
              say("functions.not-removed", { why: fromSaid(failure) })
            ),
            status: "needs_sign_in" as const,
          })
        )
      )
    );
    // An Identity Center sign-in is signed out at AWS while its token still works, and its
    // roles' keys are dropped; whatever AWS answers, the account goes.
    yield* (yield* Roles).signOut(suite, record);
    // An Amazon device is removed at Amazon, this device only; whatever Amazon answers, the
    // account goes, and the wide event says whether the device went with it.
    const deregistered = yield* (yield* AmazonSignIns).deregister(
      service,
      record
    );
    if (deregistered !== "none") {
      log.set({ connect: { deregistered } });
    }
    // A token gh got ends at GitHub too, once nothing here holds it (below).
    const tokens = yield* GitHubTokens;
    const tokenGoes = yield* tokens.remember(service, record);
    // Then the record: an account without a saved sign-in asks for a new one, while a saved
    // sign-in without an account would be a token nothing lists. A key connect kept from a paste
    // goes with it, and is marked first; one the person keeps in the store stays there.
    const keyGoes = yield* markLeaving(record.secret);
    yield* deleteAccount(record, (yield* defaultCopies(suite)).length > 0);
    // A keeper that asked for the session between the two (a sign-in saving just then) made it
    // again. One asking from now on finds no record, and deletes what it wrote itself. A delete
    // that fails leaves the session to be deleted when the name is connected again.
    yield* deleteLeftSessions(sites, record.account);
    yield* (
      (yield* Credentials)
        // Its own grant only: a sign-in under the name since keeps the one it wrote.
        .forget(suite, record.account, record.account_id)
        .pipe(
          Effect.catchTag("ServiceUnavailable", ({ reason }) =>
            Effect.logWarning(`its saved sign-in was not deleted: ${reason}`)
          )
        )
    );
    // The person's inputs go with the account, and what they were told of it.
    yield* forgetInputs(record);
    yield* forgetTold(suite, record.account);
    const ended =
      record.secret === undefined
        ? undefined
        : yield* endKey(record.secret, keyGoes);
    if (ended !== undefined) {
      log.set({ connect: { key: ended } });
    }
    yield* takesBack;
    yield* tokenGoes;
    yield* tokens.soon;
    // web-sessions forgets the session connect deleted.
    yield* forgetAtWebSessions(sites, record.account);
    yield* announceRemoved(name, suite, record);
    const gone = { account: record.account, service: suite };
    return ended === undefined ? gone : { ...gone, key: ended };
  });

export const removeAccountLive = implement(removeAccount, (input) =>
  Effect.gen(function* removeAccountHandler() {
    const agreed = yield* resolveAccount(input);
    yield* requireUnlinked(agreed.record);
    const removeAgreed = Effect.gen(function* removeAgreed() {
      // By its stored name: a rename meanwhile may have taken the name it was asked by.
      const there = { account: agreed.record.account, service: input.service };
      const { record, service, suite } = yield* resolveAccount(there);
      // That took a while: the name may be another account's by now, which nobody agreed to.
      if (!sameAccount(record, agreed.record)) {
        return yield* missingAccount(suite, record.account, service.id, []);
      }
      yield* keepChoice(record).pipe(oneInApp(suite));
      const gone = yield* removeHeld(there);
      // Whatever becomes of this, no tool is called for the account any more.
      yield* dropAgentsOf(record).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "its sign-in for agents was not ended yet; the next check does",
            cause
          )
        )
      );
      yield* forgetAgentsWay(record).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "what was chosen for agents on it was not forgotten yet; the next check does",
            cause
          )
        )
      );
      return gone;
    }).pipe(changingAccount(input.service));
    return yield* Effect.gen(function* firstThenGone() {
      // Outside the lock: what is done first is done through connect.
      const undone = yield* doneFirst(agreed.record);
      const gone = yield* removeAgreed;
      return undone === undefined ? gone : { ...gone, undone };
    }).pipe(
      whileBeingRemoved(
        agreed.record,
        unavailable(agreed.suite, say("functions.being-removed"))
      )
    );
  })
);

/** An account with this title, or with none: then under its stored name, or as nobody named it. */
const titledAs = (
  stored: AccountRecord,
  title: string | undefined,
  isUnnamed: boolean,
  fromEmail: boolean
): AccountRecord => {
  const untitled = Struct.omit(stored, ["title", "from_email"]);
  if (isUnnamed) {
    return Struct.omit(untitled, ["named"]);
  }
  const name = title === undefined ? { named: true as const } : { title };
  return {
    ...untitled,
    ...name,
    ...(fromEmail && { from_email: true as const }),
  };
};

/**
 * Only what is shown changes: the sign-in, the inputs, the copies other workers read and a person's
 * Allow are kept under the stored name, which stays. No event is raised, since the account is the
 * same one in the same state; an open Connections page reads again because this function ran.
 */
export const renameAccountLive = implement(renameAccount, (input) =>
  Effect.gen(function* renameAccountHandler() {
    const log = yield* EvlogLogger;
    const { record, service, suite } = yield* resolveAccount(input);
    // Without a name it goes by its stored one, which then says nobody's choice.
    const { to = record.account } = input;
    log.set({ connect: { to } });
    if (isBeingRemoved(record)) {
      return yield* unavailable(suite, say("functions.being-removed"));
    }
    const own = to === record.account;
    const change = Effect.gen(function* changing() {
      const rows = yield* accountsIncludingSteps(suite);
      // What the page compares. The new name is a label, lowercase and without spaces, as every
      // stored name and title is, so no case or space tells two of them apart.
      const shown = rows.some(
        (row) =>
          row.account !== record.account &&
          (row.account === to || row.display_name === to)
      );
      // Connect gives names such as main-2 to new accounts by itself.
      if (!own && isOwnLabel(to)) {
        return yield* new NameTaken({ account: to, own: true, service: suite });
      }
      // A record that does not read is in no list, and its name is still its account's.
      const held = yield* readStoredAccount(suite, to);
      const taken =
        shown ||
        held._tag !== "absent" ||
        // In the suites of one app a name is one person's.
        (sharesApp(suite) &&
          (yield* someoneElses(suite, record.identity.id, to)));
      if (!own && taken) {
        return yield* new NameTaken({ account: to, service: suite });
      }
      const account_id = yield* accountIdOf(record);
      const known = { ...record, account_id };
      if (record.title !== undefined) {
        yield* leaveTitle(suite, record.title);
      }
      if (!own) {
        yield* giveTitle(known, to);
      }
      return yield* modifyAccount(record, (stored) => {
        if (!sameAccount(stored, known)) {
          return Option.none();
        }
        return Option.some(
          titledAs(
            stored,
            own ? undefined : to,
            input.to === undefined,
            input.from_email === true
          )
        );
      });
    });
    // A sign-in may be saving another account of the app under this name now.
    const renamed = yield* change.pipe(whileNaming(suite), oneInApp(suite));
    if (Option.isNone(renamed)) {
      return yield* missingAccount(
        suite,
        record.account,
        service.id,
        yield* callNames(suite, yield* accountsOf(suite))
      );
    }
    return { account: record.account, service: suite };
  }).pipe(changingAccount(input.service))
);

/** connect::accounts::on-attempt-ended: what it is raised with is what observers see. */
export const attemptEndedLive = implement(attemptEnded, (event) =>
  Effect.succeed(event)
);

/** connect::accounts::on-sign-in-ended: what it is raised with is what observers see. */
export const signInEndedLive = implement(signInEnded, (event) =>
  Effect.gen(function* signInEndedHandler() {
    const log = yield* EvlogLogger;
    log.set({
      connect: {
        account: event.account,
        outcome: event.outcome,
        service: event.service,
      },
    });
    return event;
  })
);

// An event is a function its source calls: the handler returns what it was called with, and
// that is what observers see.
export const accountChangedLive = implement(accountChanged, (event) =>
  Effect.gen(function* accountChangedHandler() {
    const log = yield* EvlogLogger;
    log.set({
      connect: {
        account: event.account,
        service: event.service,
        status: event.status,
      },
    });
    return event;
  })
);

export const getAccountLive = implement(getAccount, (input) =>
  Effect.gen(function* getAccountHandler() {
    const row = yield* accountForRead(input);
    const log = yield* EvlogLogger;
    // For a worker-driven account, omit connect.account from the wide event because the label
    // may be a phone number. On lookup failure, the caller's AccountNotFound message can
    // name the requested label or list the available labels.
    log.set({
      connect: isServiceAccount(row)
        ? { account: row.account, service: input.service }
        : { service: input.service, worker_driven: true },
    });
    if (!isServiceAccount(row)) {
      return row;
    }
    return yield* withAgentsWay(row);
  })
);

/** Where a request goes: signed as a role, to a discovered target, or to the API. */
const routed = (
  service: Service,
  record: AccountRecord,
  input: typeof request.input.Type,
  discovered: Discovered | undefined,
  store: string | undefined
) => {
  if (input.sign !== undefined) {
    return sendSigned(service, record, input, input.sign).pipe(
      Effect.tap(({ status }) =>
        // Its role's keys came with the account's own sign-in, so the account works.
        heedsUse(record, service) && status >= 200 && status < 300
          ? keyWorked(service, record)
          : Effect.void
      )
    );
  }
  // A media origin's bytes, with the account's own token, judged on its own (media.ts).
  if (input.media !== undefined) {
    return sendAs(service, record, input);
  }
  if (input.target !== undefined && discovered !== undefined) {
    return sendToTarget(service, discovered, record, input, input.target);
  }
  if (discovered === undefined) {
    return sendAs(service, record, input, store).pipe(
      Effect.tap((answer) => heedApi(service, record, input, answer))
    );
  }
  // A service that lists discovered items may hand their tokens back anywhere, not only in the
  // list: every answer of it has each item's token blanked, whatever its path or form, an answer
  // naming an item the list did not hold is withheld unless a new read of the list holds it, and
  // the list itself is read as JSON only.
  return Effect.gen(function* withItems() {
    const refusal = whyNotList(service, input);
    if (refusal !== undefined) {
      return yield* requestRefused(refusal);
    }
    return yield* answeredWithItems(
      service,
      discovered,
      record,
      { base64: input.answer === "base64", path: input.path },
      (blank) => sendAs(service, record, input, store, blank, false)
    );
  });
};

/** What an answer says of redirects, filled one field at a time. */
interface NamedRedirect {
  redirect?: string | null;
  redirect_host?: string | null;
}

/**
 * Where the answer redirects to, for its caller. Not for a service that lists discovered items, whose
 * tokens are blanked from the headers and the body and not from here; nor for a media origin's
 * answer, whose address is not the service's. A caller that wants no redirect followed is told
 * even then that none was: no request to an item, a media origin or a signed origin follows one.
 */
export const namedRedirect = (
  service: Service,
  { media, redirects }: Pick<typeof request.input.Type, "media" | "redirects">,
  {
    redirect,
    redirect_host: host,
  }: Pick<ApiResponse, "redirect" | "redirect_host" | "status">
): NamedRedirect => {
  const isNamed = service.api.discovered === undefined && media === undefined;
  if (redirects === "none") {
    return {
      redirect: isNamed ? (redirect ?? null) : null,
      redirect_host: isNamed ? (host ?? null) : null,
    };
  }
  const named: NamedRedirect = {};
  if (isNamed && redirect !== undefined) {
    named.redirect = redirect;
  }
  if (isNamed && host !== undefined) {
    named.redirect_host = host;
  }
  return named;
};

const useForRequest = (
  service: Service,
  input: typeof request.input.Type
): TokenUse => {
  const why = input.instead_of_tools;
  if (
    why === undefined ||
    (why.reason === "no_tool" &&
      service.without_tool?.includes(why.function) !== true) ||
    (why.reason === "watch" && !isWatchRequest(service, input))
  ) {
    return { for: "unsaid" };
  }
  return { for: "request", why };
};

/**
 * connect::request and connect::request-secret, one body: `secret` is the door it serves, and a
 * path the description's api.secret_answers selects goes through that door alone.
 */
const requestBody = (
  input: typeof request.input.Type,
  { secret }: { readonly secret: boolean }
) =>
  Effect.gen(function* requestHandler() {
    const log = yield* EvlogLogger;
    log.set({
      connect: {
        method: input.method,
        path:
          input.params === undefined ? input.path : shownTemplate(input.path),
      },
    });
    if (secret) {
      log.set({ connect: { secret } });
    }
    const why = input.instead_of_tools;
    const watch = why?.reason === "watch";
    const carried = yield* serviceForRequest(input.service, secret, why);
    // The door is judged on the path filled in, before any account or token is read.
    const refused =
      whyNotSent(carried, input) ??
      whyNotMedia(carried, input, secret) ??
      wrongDoor(carried, input, secret);
    if (refused !== undefined) {
      return yield* requestRefused(refused);
    }
    const { discovered } = carried.api;
    const { record: account, service } = yield* resolve(carried, input.account);
    const record = yield* beginObservation(account);
    // A store a request names is one of the fixed list, checked before any token is read.
    const store =
      input.site === undefined || !isAmazon(service)
        ? undefined
        : storeFor(service, record, input.site, yield* ownPlace);
    if (store?.ok === false) {
      log.set({ connect: { refused: "site" } });
      return yield* requestRefused(store.reason);
    }
    if (store !== undefined) {
      log.set({ connect: { site: input.site } });
    }
    // A signed request goes to the origin it names, as the role; one with a target to that
    // item's address, with its token; one with a site to that store; the rest to the API, as
    // the account.
    const use = useForRequest(service, input);
    if (why !== undefined) {
      log.set({ connect: { instead_of_tools: why } });
    }
    const response = yield* Effect.gen(function* sent() {
      return yield* routed(
        service,
        record,
        watch ? { ...input, redirects: "none" } : input,
        discovered,
        store?.origin
      );
    }).pipe(Effect.provideService(TokenUseNow, use));
    if (watch && REDIRECTS.has(response.status)) {
      return yield* unavailable(service.id, say("tools.redirected"));
    }
    yield* observeAnswer(record, service.id, response);
    log.set({ connect: { status: response.status } });
    if (input.target !== undefined) {
      log.set({ connect: { target: input.target } });
    }
    if (input.sign !== undefined) {
      log.set({ connect: { signed: input.sign.origin } });
    }
    // A declared origin, never the caller's words: whyNotMedia matched it against the list.
    if (input.media !== undefined) {
      log.set({ connect: { media: input.media.origin } });
    }
    return {
      account: record.account,
      ...saidBlanked(response),
      body: response.body,
      content_type: response.content_type,
      headers: response.headers,
      labels: record.labels ?? [],
      ...namedRedirect(carried, input, response),
      status: response.status,
    };
  });

export const requestLive = implement(request, (input) =>
  requestBody(input, { secret: false })
);

export const requestSecretLive = implement(requestSecret, (input) =>
  requestBody(input, { secret: true })
);
