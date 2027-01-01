// A sign-in from the click to the saved account: the link to the service's consent page, and what
// happens when the service sends the browser back. A sign-in is to a suite: it asks for what
// every service a person turns on needs, and turns on those the person granted.
import type { Redacted } from "effect";
import { Cause, Clock, Context, Effect, Layer, Option, Result } from "effect";
import type { HttpClient } from "effect/http";
import { failureKind } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import * as oauth4webapi from "oauth4webapi";

import {
  accountIdOf,
  accountsOf,
  accountsOfApp,
  announceConnected,
  membersOf,
  movedSince,
  namedBy,
  nameFor,
  now,
  onAmong,
  onOf,
  boundOf,
  pageMarkOf,
  personConflict,
  publicUrl,
  renewalWidens,
  sameAccount,
  samePerson,
  services,
  setDefault,
  signsInAt,
  signInBinding,
  storedAccount,
  suiteName,
  suiteOf,
  updateAccount,
} from "./accounts.ts";
import type {
  AccountRecord,
  AccountsEnv,
  Person,
  Renewed,
} from "./accounts.ts";
import { sweepAgents } from "./agents-account.ts";
import { coveredBy } from "./agents-plan.ts";
import type { ToolsAsked } from "./agents-plan.ts";
import { apartOf, appSuite, isForAgents, sharesApp } from "./apart.ts";
import { identityBinding, whoIs } from "./api.ts";
import { oneInApp } from "./app-lock.ts";
import { Attempts } from "./attempts.ts";
import type { Progress } from "./attempts.ts";
import { baseOf, callbackParams, callbackUri } from "./callback.ts";
import { listedConsole } from "./consoles.ts";
import { isGitHubCli, isOAuth } from "./contracts.ts";
import type { OAuthService, Service, SignInFailed } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { copyPasted } from "./declared-copies.ts";
import { BegunOnPage } from "./declared-gate.ts";
import type { InUse } from "./declared-use.ts";
import { fromSaid, notBegun, signInFailed } from "./failures.ts";
import { checkSoon } from "./first-checks.ts";
import { askedOnly, askedScopes } from "./grant.ts";
import { changedSince, keepSignIn, madeMeanwhile } from "./keep-renewal.ts";
import {
  forgetSignIn,
  LATE_MS,
  keepSignIn as keepUnderWay,
  keptSignIn,
  signInKey,
  tidySignIns,
  useUp,
} from "./kept-sign-ins.ts";
import type { KeptSignIn } from "./kept-sign-ins.ts";
import { clientBinding } from "./oauth-clients.ts";
import type { OAuthRejected } from "./oauth-rejected.ts";
import type { OAuthUnavailable } from "./oauth-unavailable.ts";
import { OAuth } from "./oauth.ts";
import type { OAuthNotSetUp, Tokens } from "./oauth.ts";
import { Operator } from "./operator.ts";
import { agentsOn, isOwnId, seeingOwn } from "./own-services.ts";
import { rereadPages } from "./pages-reread.ts";
import { provedBy } from "./proof.ts";
import { reviewExtras } from "./review-scopes.ts";
import { nameOf, say, statusSaid, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import {
  crashedAsNotSaved,
  savedAfterwards,
  whileSaving,
} from "./saving-sign-in.ts";
import { cannotUse, keptChoice, keptOut, rechosen } from "./service-choice.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { StartedFrom } from "./sign-in-origin.ts";
import type { Origin } from "./sign-in-origin.ts";
import { reviewTab, signInPlan } from "./sign-in-plan.ts";
import { mayStart } from "./start-service.ts";
import { TokenStore } from "./token-store.ts";
import { ToolWaiting } from "./tool-waiting.ts";

/** The services named one after another: `Gmail`, `Gmail and Drive`, `Gmail and Drive and Docs`. */
const namesOf = (named: readonly Service[]): Said => {
  const [first, ...rest] = named;
  if (first === undefined) {
    return say("sign-in.none");
  }
  return rest.length === 0
    ? say("sign-in.one", { service: nameOf(first) })
    : say("sign-in.more", { rest: namesOf(rest), service: nameOf(first) });
};

/** A sign-in someone started and has not finished. Kept through a restart too (kept-sign-ins.ts). */
interface Attempt {
  /** For a sign-in for agents: the account it goes with, and what it asks for. */
  readonly agents?:
    | { readonly account_id: string; readonly tools: ToolsAsked }
    | undefined;
  /** Its tab is known only after it started. */
  origin: Origin;
  /** Brought back after a restart: its record is what says that it was not used yet. */
  readonly revived?: true;
  readonly progress: Progress;
  /** The service the person clicked; the suite's sign-in is the same for each. */
  readonly service: OAuthService;
  /** Every service the sign-in asked for, of which those granted are turned on. */
  readonly services: readonly OAuthService[];
  readonly scopes: readonly string[];
  readonly account: string;
  /** Whether the name was given rather than made by connect (`named` on a new account). */
  readonly named: boolean;
  readonly clientId: string;
  /**
   * The operator's client it started with, by connect's ref: the exchange uses that client, even
   * when the default changed or the client was edited meanwhile. None for a client the worker
   * registered itself.
   */
  readonly clientRef: string | undefined;
  readonly redirectUri: string;
  readonly verifier: string;
  readonly expiresAt: number;
  /** The account's site, for a service whose address is each account's own. */
  readonly site: string | undefined;
  /** A renewal: it finishes only while the account is still there (finish). */
  readonly renew: boolean;
  /** The account id of the account under the name when it started, if one was. */
  readonly startedOn: string | undefined;
  /**
   * The person confirmed, on connect's own page, that this sign-in's declared copy replaces a key
   * that connect did not write, kept under this very name. One under another name stays. This attempt's alone: it goes with it.
   */
  readonly replaces: string | undefined;
  /** What an older connect reads of that. */
  readonly replace: boolean;
  /** Whether it began on connect's page: the account it makes carries the page's mark. */
  readonly onPage: boolean;
  /** The services the person left out, when they were asked. */
  readonly leftOut: readonly string[] | undefined;
  /** What was left out when the press began (leftOutInApp); absent in a record kept before this was. */
  readonly leftOutThen: readonly string[] | undefined;
  /** What its account had on when it began; absent in a record kept before this was. */
  readonly onThen: readonly string[] | undefined;
  /** What the same press asks for after this one, each a grant of its own (apart.ts). */
  readonly later: readonly (readonly OAuthService[])[];
  /** The provider's page it asks at, without its query. */
  readonly page: string;
  /** What the press came to before this one: absent for the first. */
  readonly sofar: Finished | undefined;
}

/** What goes on from one grant of a press to the next. */
interface Going {
  readonly progress: Progress;
  /** The provider's page the person confirmed for the press: every page of it is that one. */
  readonly page: string;
  readonly later: readonly (readonly OAuthService[])[];
  /** What was left out when the press began (Attempt's). */
  readonly leftOutThen: readonly string[] | undefined;
  readonly sofar: Finished;
}

/**
 * What an account leaves out: each by the suite and the person whose account says so, since two
 * accounts may name one service, and by the mark of the time it was taken out (service-choice.ts).
 */
const leftOutOn = ({
  identity,
  left_out: ids = [],
  left_out_marks: marks = {},
  service,
}: AccountRecord) =>
  ids.map((id) => ({
    id,
    key: `${service}/${id}/${identity.id}`,
    mark: marks[id],
  }));

/**
 * What is left out now on every account of an app, by its key and its mark, whoever's it is: nobody
 * knows who signs in when a press for a new account begins. An older connect reads the keys alone.
 */
const leftOutInApp = (suite: string) =>
  accountsOfApp(suite).pipe(
    Effect.map((records) =>
      records
        .flatMap(leftOutOn)
        .flatMap(({ key, mark }) => (mark === undefined ? [key] : [key, mark]))
    )
  );

/** Every account of an app that is the same person's. */
const accountsOfPerson = (suite: string, person: Person) =>
  accountsOfApp(suite).pipe(
    Effect.map((records) =>
      records.filter((record) => samePerson(record, person))
    )
  );

/** What was left out when a sign-in starts: a later page has the press's own. */
const leftOutAtStart = (going: Going | undefined, suite: string) =>
  going === undefined ? leftOutInApp(suite) : Effect.succeed(going.leftOutThen);

/**
 * The services the person took out since a press began: their later word, which no page of it undoes.
 * One left out before too, on this account or another, hides nothing: its mark is another.
 */
const takenOut = (
  then: readonly string[] | undefined,
  records: readonly AccountRecord[]
): readonly string[] =>
  then === undefined
    ? []
    : records.flatMap((record) =>
        leftOutOn(record).flatMap(({ id, key, mark }) =>
          then.includes(mark ?? key) ? [] : [id]
        )
      );

/**
 * What a sign-in's account had on when it began and has off now, though the provider withheld none
 * of it: the person took it out, also where the account that kept their choice is gone since.
 */
const goneOff = (
  { onThen = [] }: Attempt,
  existing: AccountRecord | undefined
): readonly string[] => {
  if (existing === undefined) {
    return [];
  }
  const { not_for_account: cannot = [], withheld = [] } = existing;
  const explained = new Set([
    ...Object.keys(onOf(existing)),
    ...cannot,
    ...withheld,
  ]);
  return onThen.filter((id) => !explained.has(id));
};

/**
 * Whether a renewal finds its account gone, or any service it would save off, as the account is
 * read just before the sign-in is saved: it was removed, or made again with less, while the
 * consent page was open. Every service the sign-in saves must still be on.
 */
const renewalGone = (attempt: Attempt, existing: AccountRecord | undefined) =>
  attempt.renew &&
  renewalWidens(
    existing,
    attempt.services.map((member) => member.id)
  );

/** Whether a sign-in adds to an account whose own sign-in still works, and so stands without it. */
const addsTo = (
  attempt: Attempt,
  existing: AccountRecord | undefined
): existing is AccountRecord =>
  !attempt.renew && existing?.status === "connected";

/**
 * Why a sign-in can no longer finish for the account it started on, if it cannot: a renewal finds
 * its account gone or narrowed (renewalGone), the account under the name is no longer the one it
 * started on (changedSince), or it has a service on that this sign-in did not ask for, or the
 * person took one out meanwhile that it would turn on (`out`).
 */
const lostSince = (
  attempt: Attempt,
  existing: AccountRecord | undefined,
  registered: readonly string[],
  out: readonly string[]
) => {
  const suite = suiteNameOf(attempt.service);
  if (renewalGone(attempt, existing)) {
    return say("sign-in.renew-widens", { suite });
  }
  // The grant replaces the account's: one that did not ask for a service the account has on now
  // (another sign-in turned it on meanwhile) would leave that service without its scopes.
  const asked = new Set(attempt.services.map(({ id }) => id));
  const beyond =
    (attempt.renew || addsTo(attempt, existing)) &&
    Object.keys(existing === undefined ? {} : onOf(existing)).some(
      (id) => registered.includes(id) && !asked.has(id)
    );
  const undoes = !attempt.renew && out.some((id) => asked.has(id));
  return beyond || undoes || changedSince(attempt.startedOn, existing)
    ? say(attempt.renew ? "sign-in.renewal-lost" : "sign-in.account-changed", {
        suite,
      })
    : undefined;
};

/**
 * What a renewal renews: the services it asked for, and any the account has on that is no longer
 * registered, which it cannot ask for and which goes off with the account's old grant.
 */
const renewedBy = (
  attempt: Attempt,
  existing: AccountRecord | undefined,
  registered: readonly string[]
): Renewed => ({
  asked: attempt.services.map(({ id }) => id),
  services: [
    ...new Set([
      ...attempt.services.map(({ id }) => id),
      ...Object.keys(existing === undefined ? {} : onOf(existing)).filter(
        (id) => !registered.includes(id)
      ),
    ]),
  ],
});

/** A sign-in as it is kept: everything of it but who follows it. */
const toKeep = ({
  progress,
  revived: _revived,
  ...rest
}: Attempt): KeptSignIn => ({
  ...rest,
  attempt: progress.id,
  follows: progress.service,
});

const allOAuth = (all: readonly Service[]) => all.filter(isOAuth);

/** The sign-in that was kept, followed by `progress` again. */
const fromKept = (
  {
    attempt: _id,
    follows: _row,
    later,
    service,
    services: asked,
    sofar,
    ...rest
  }: KeptSignIn,
  progress: Progress
): Attempt | undefined =>
  isOAuth(service)
    ? {
        clientRef: undefined,
        leftOut: undefined,
        // One kept by an older connect says that a yes was given, not for which name: none.
        replaces: undefined,
        site: undefined,
        startedOn: undefined,
        leftOutThen: undefined,
        onThen: undefined,
        ...rest,
        later: later.map(allOAuth),
        revived: true,
        sofar:
          sofar === undefined
            ? undefined
            : {
                ...sofar,
                // One kept before ids were has names alone: each stands as it was collected.
                lacking:
                  sofar.lacking ??
                  sofar.withheld.map((name) => ({ id: "", name })),
              },
        progress,
        service,
        services: allOAuth(asked),
      }
    : undefined;

/** A service the person asked for and did not get, with the name it had then. */
type Lacking = Pick<Service, "id" | "name">;

export interface Finished {
  readonly service: Service;
  readonly record: AccountRecord;
  /** Services the person asked for but did not grant what they need. */
  readonly withheld: readonly string[];
  /** The same by id: a name may change, and two services may have one. */
  readonly lacking: readonly Lacking[];
  /** Another sign-in of the same person made the account meanwhile: only this one's choice was kept. */
  readonly overtaken?: true;
  /** The sign-in had already finished: this is its result again, and nothing was done now. */
  readonly again?: true;
  /** The same press is not over: what the provider is asked for next, and where. */
  readonly next?: Next;
}

/** The next grant of a press: a suite kept apart from the one before (apart.ts). */
export interface Next {
  readonly suite: string;
  readonly name: string;
  readonly because: string;
  readonly state: string;
  readonly url: string;
  readonly expiresAt: number;
}

const union = (lists: readonly (readonly string[])[]): string[] => [
  ...new Set(lists.flat()),
];

/**
 * Whether everything a service needs was granted. A sign-in for agents needs what the tools of at
 * least one service do.
 */
const grants = (
  service: OAuthService,
  granted: readonly string[],
  agents: Attempt["agents"]
) =>
  service.auth.scopes.every((scope) => granted.includes(scope)) &&
  (agents === undefined ||
    Object.keys(coveredBy(agents.tools, granted)).length > 0);

/** Who the provider need not ask to choose: whoever began the press, or renews a grant kept apart. */
const hintFor = (
  {
    agents,
    existing,
    renew,
    service,
  }: Effect.Success<ReturnType<typeof signInPlan>>,
  going: Going | undefined
) => {
  if (agents !== undefined) {
    return agents.ordinary.identity.id;
  }
  if (going !== undefined) {
    return going.sofar.record.identity.id;
  }
  // As Google asks for Google Cloud every day.
  return renew && apartOf(suiteOf(service)) !== undefined
    ? existing?.identity.id
    : undefined;
};

/**
 * Whether a later page of a press is not what the person confirmed: another page of the provider, or
 * a service that moved since, which its own row shows and has confirmed, never a press in passing.
 */
const strays = (
  going: Going,
  { asked, existing }: Effect.Success<ReturnType<typeof signInPlan>>,
  page: string
) =>
  going.page !== page ||
  (existing !== undefined &&
    asked.some((member) => movedSince(member, existing).length > 0));

/** Whose a sign-in for agents will be, and what it asks for; nothing of any other. */
const agentsAttempt = Effect.fnUntraced(function* agentsAttempt({
  agents,
}: Effect.Success<ReturnType<typeof signInPlan>>) {
  return agents === undefined
    ? undefined
    : {
        account_id: yield* accountIdOf(agents.ordinary),
        tools: agents.tools,
      };
});

/**
 * The name a press goes on under: the person's in the next suite, and for agents that of the very
 * account it will go with.
 */
const nameOfNext = Effect.fnUntraced(function* nameOfNext(
  suite: string,
  sofar: AccountRecord
) {
  const account = isForAgents(suite)
    ? (yield* accountsOf(appSuite(suite))).find((each) =>
        samePerson(each, sofar)
      )
    : undefined;
  return (
    account?.account ??
    (yield* nameFor(suite, sofar.identity.id, sofar.account))
  );
});

/**
 * Whether a new account gets its name only once it is known who signed in. One for agents has the
 * name of the account it goes with, given as it began.
 */
const isNamedNow = ({ agents, service }: Attempt) =>
  agents === undefined && sharesApp(suiteOf(service));

/** Before a sign-in for agents: what a removal could not end would be taken for this account's. */
const sweptFor = (given: Service) =>
  isForAgents(suiteOf(given)) ? sweepAgents : Effect.void;

/** What the first page of a press has behind and before it. */
const firstOf = ({ later }: Effect.Success<ReturnType<typeof signInPlan>>) => ({
  later,
  progress: undefined,
  sofar: undefined,
});

/** Why a sign-in did not start, for the person. */
const notStarted =
  (service: OAuthService) =>
  (failure: OAuthNotSetUp | OAuthRejected | OAuthUnavailable) => {
    const suite = suiteNameOf(service);
    if (failure._tag !== "OAuthNotSetUp") {
      return notBegun(suite, failure);
    }
    return signInFailed(
      "not_set_up",
      say(
        failure.client_ref === undefined
          ? "sign-in.not-set-up"
          : "sign-in.client-not-set",
        { suite }
      )
    );
  };

/** An address without its query: the page of the provider itself. */
const pageAt = (address: string) => {
  const url = URL.parse(address);
  return url === null ? "" : `${url.origin}${url.pathname}`;
};

/** Whether a sign-in goes anywhere but where the person confirmed, or with another app. */
const elsewhere = (
  reviewed: Effect.Success<ReturnType<typeof reviewTab>>,
  started: Effect.Success<ReturnType<(typeof OAuth.Service)["authorize"]>>
) => {
  const target = URL.parse(started.url);
  return (
    (reviewed.id !== undefined && started.clientId !== reviewed.id) ||
    started.clientRef !== reviewed.ref ||
    target?.origin !== reviewed.publicReview.address ||
    target.pathname !== reviewed.path
  );
};

/** What a grant is enough for, of the services a sign-in asked for. */
interface Turned {
  /** Those granted that this account can never use. */
  readonly cannot: readonly OAuthService[];
  readonly first: OAuthService;
  readonly left: readonly OAuthService[];
  readonly on: readonly OAuthService[];
}

/** The services on one list for the person: a suite's, and those of suites kept apart from it. */
const listedWith = (suite: string) =>
  services.list.pipe(
    Effect.map((all) =>
      all
        .filter((member) => appSuite(suiteOf(member)) === appSuite(suite))
        .map(({ id }) => id)
    )
  );

/** What a sign-in leaves out, with what was taken out since that a later page would ask for. */
const withTakenOut = (
  leftOut: readonly string[] | undefined,
  then: readonly string[] | undefined,
  existing: AccountRecord | undefined
) =>
  leftOut === undefined || existing === undefined
    ? leftOut
    : [...leftOut, ...takenOut(then, [existing])];

/** The services on for a person, on whichever of these accounts of theirs (onAmong). */
const onFor = (records: readonly AccountRecord[]) =>
  services.list.pipe(Effect.map((listed) => onAmong(records, listed)));

/** What a person has on and took out since a press began: undefined while the store cannot say. */
const standingOf = (
  record: AccountRecord,
  then: readonly string[] | undefined
) =>
  Effect.gen(function* standing() {
    const records = yield* accountsOfPerson(record.service, record);
    return { on: yield* onFor(records), out: takenOut(then, records) };
  }).pipe(
    Effect.catchDefect((defect) =>
      Effect.logWarning(
        `what a person took out during a sign-in could not be read: ${failureKind(Cause.fail(defect))}`
      )
    )
  );

/** What a press lacks, as Finished says it: by id, and by the names a person reads. */
const without = (lacking: readonly Lacking[]) => ({
  lacking: lacking.map(({ id, name }) => ({ id, name })),
  withheld: lacking.map(({ name }) => name),
});

/**
 * Of what a press collected, what is still off and not taken out since, by the name it has now.
 * While the store cannot say, it stands as it was collected.
 */
const stillLacking = (
  record: AccountRecord,
  lacking: readonly Lacking[],
  then: readonly string[] | undefined
) =>
  Effect.gen(function* stillOff() {
    const standing =
      lacking.length === 0 ? undefined : yield* standingOf(record, then);
    if (standing === undefined) {
      return lacking;
    }
    const settled = new Set([...standing.on, ...standing.out]);
    const names = new Map(
      (yield* services.list).map(({ id, name }) => [id, name])
    );
    return lacking.flatMap(({ id, name }) =>
      settled.has(id) ? [] : [{ id, name: names.get(id) ?? name }]
    );
  }).pipe(
    Effect.catchDefect((defect) =>
      Effect.logWarning(
        `what a press still lacks could not be read: ${failureKind(Cause.fail(defect))}`
      ).pipe(Effect.as(lacking))
    )
  );

/**
 * What a person lacks of the services a grant apart was asked for and did not give: not what another
 * sign-in of theirs has on, nor what they took out meanwhile. Kept on the account the press began
 * with, since the page shows one list for both, and one line for what the provider did not give.
 * Undefined while the store cannot say what they have: nothing is noted then.
 */
const noteLacking = (
  record: AccountRecord,
  wanted: readonly Lacking[],
  then: readonly string[] | undefined
) =>
  Effect.gen(function* noting() {
    const standing = yield* standingOf(record, then);
    if (standing === undefined) {
      return;
    }
    const { on, out } = standing;
    const lacks = wanted.filter(
      ({ id }) => !on.includes(id) && !out.includes(id)
    );
    if (lacks.length > 0) {
      yield* savedAfterwards(
        updateAccount(record, (current) =>
          // Removed meanwhile, and its name given to another account: that one was asked for nothing.
          sameAccount(current, record)
            ? rechosen(current, {
                asked: lacks.map(({ id }) => id),
                on: Object.keys(onOf(current)),
              })
            : current
        ),
        NOTED
      );
    }
    return lacks;
    // Alone among what turns a service on or takes it out: what was read is still so when written.
  }).pipe(oneInApp(record.service));

/** What a sign-in was granted is left out or withheld no more, whichever account of theirs said so. */
const settledFor = Effect.fnUntraced(function* settledFor(
  others: readonly AccountRecord[],
  ids: readonly string[]
) {
  for (const other of others) {
    yield* updateAccount(other, (current) =>
      sameAccount(current, other)
        ? rechosen(current, {
            asked: [],
            on: [...Object.keys(onOf(current)), ...ids],
          })
        : current
    );
  }
});

/**
 * An account a press connected, as it is now, under whichever name; none once it was removed. While
 * the store cannot say, it is as it was.
 */
const asItIs = (record: AccountRecord) =>
  accountsOf(record.service).pipe(
    Effect.map((all) => all.find((each) => sameAccount(each, record))),
    Effect.catchDefect((defect) =>
      Effect.logWarning(
        `whether an account is still there could not be read: ${failureKind(Cause.fail(defect))}`
      ).pipe(Effect.as(record))
    )
  );

/** Announces a press's account once more, with what it was not given, while it is still that one. */
const sayWithout = Effect.fnUntraced(function* sayWithout(
  name: string,
  record: AccountRecord,
  withheld: readonly string[]
) {
  const current = yield* storedAccount(record);
  if (
    Option.isSome(current) &&
    sameAccount(current.value, record) &&
    current.value.status === "connected"
  ) {
    yield* announceConnected(
      name,
      current.value,
      yield* now,
      `, without ${withheld.join(", ")}`
    );
  }
});

/** What is lost when that note cannot be written, for the log. */
const NOTED = "noted with what a later page gave";

/**
 * Keeps what the person chose in a sign-in on the account another one made, while `stands` says, as
 * it is written, that this is still that account with all the sign-in was to make.
 */
const keepChosen = Effect.fnUntraced(function* keepChosen(
  attempt: Attempt,
  theirs: AccountRecord,
  cannot: readonly OAuthService[],
  stands: (current: AccountRecord) => boolean
) {
  const listed = yield* listedWith(suiteOf(attempt.service));
  yield* updateAccount(theirs, (current) => {
    if (!sameAccount(current, theirs) || !stands(current)) {
      return current;
    }
    // What the person took out since this one began is their later word, whatever it asked for.
    const out = takenOut(attempt.leftOutThen, [current]);
    return rechosen(current, {
      asked: attempt.services.flatMap(({ id }) =>
        out.includes(id) ? [] : [id]
      ),
      leftOut: keptOut(
        current,
        withTakenOut(attempt.leftOut, attempt.leftOutThen, current),
        listed
      ),
      notFor: cannot.map(({ id }) => id),
      on: Object.keys(onOf(current)),
    });
  }).pipe(
    Effect.catchDefect((defect) =>
      Effect.logWarning(
        `what a person left out at a sign-in was not kept: ${failureKind(Cause.fail(defect))}`
      )
    )
  );
  const stored = Option.getOrUndefined(yield* storedAccount(theirs));
  return stored !== undefined && sameAccount(stored, theirs) && stands(stored)
    ? stored
    : undefined;
});

/**
 * The account another sign-in of the same person made meanwhile (madeMeanwhile), with what the
 * person chose in this one written on it: as it is then, or none when there is no such account, or
 * it is no longer that one, no longer connected or no longer has all this one was to make.
 */
const madeByAnother = Effect.fnUntraced(function* madeByAnother(
  attempt: Attempt,
  existing: AccountRecord | undefined,
  { cannot, on }: Pick<Turned, "cannot" | "on">,
  granted: readonly string[],
  personId: string
) {
  const made = (record: AccountRecord | undefined) =>
    madeMeanwhile(
      {
        leftOut: attempt.leftOut,
        on,
        scopes: granted.filter((scope) =>
          on.some(({ auth }) => askedScopes(auth).includes(scope))
        ),
        site: attempt.site,
        startedOn: attempt.startedOn,
      },
      record,
      ({ client_id: client, identity }) =>
        identity.id === personId &&
        // What the person chose for this one alone is not dropped unsaid: to replace a key kept
        // elsewhere, or another OAuth app.
        !attempt.replace &&
        client === attempt.clientId
    );
  const theirs = made(existing);
  return theirs === undefined
    ? undefined
    : yield* keepChosen(
        attempt,
        theirs,
        cannot,
        (current) => made(current) !== undefined
      );
});

/**
 * Whether the account another sign-in made is all that this one, which nobody finished, was to make:
 * each of its services on for the person or not for them, none on that they left out, and nothing
 * chosen for this one alone, such as another OAuth app.
 */
const madeAsChosen = Effect.fnUntraced(function* madeAsChosen(
  attempt: Attempt,
  record: AccountRecord
) {
  const theirs = yield* accountsOfPerson(record.service, record);
  const on = yield* onFor(theirs);
  const never = theirs.flatMap(({ not_for_account: ids = [] }) => ids);
  const settled = new Set([...on, ...never]);
  const chosen = [...attempt.services, ...attempt.later.flat()];
  const leavesOn = (attempt.leftOut ?? []).some((id) => on.includes(id));
  if (
    attempt.replace ||
    record.client_id !== attempt.clientId ||
    leavesOn ||
    chosen.some(({ id }) => !settled.has(id))
  ) {
    return false;
  }
  const kept = yield* keepChosen(
    attempt,
    record,
    attempt.services.filter(({ id }) => never.includes(id)),
    ({ status }) => status === "connected"
  );
  return kept !== undefined;
});

/** How long a sign-in with a code waits: GitHub's codes last fifteen minutes. */
const BY_TOKEN_MINUTES = 15;

/** How long an attempt waits for the first of its sign-ins to start, which then says how long. */
const STARTS_WITHIN_MS = 60_000;

/** How long a used-up sign-in is remembered: longer than one is kept (kept-sign-ins.ts). */
const SPENT_MS = 24 * 60 * 60_000;
const spentUntil = (at: number, attempt: Attempt | undefined) =>
  Math.max(at + SPENT_MS, (attempt?.expiresAt ?? at) + 2 * LATE_MS);

/** A `state` as connect makes one: anything else is none of its own, and is not looked up. */
const STATE = /^[\w-]{43}$/u;

/** What became of a sign-in connect does not hold. */
export type Revived =
  | { readonly is: "unknown" }
  | { readonly is: "later" }
  | { readonly is: "back"; readonly service: string };
const UNKNOWN = { is: "unknown" } as const;
const LATER = { is: "later" } as const;

/** Sign-ins in progress at once. Past this, starting another is refused until some run out. */
const MOST_ATTEMPTS = 200;

type FinishEnv = AccountsEnv | CurrentSettings | HttpClient.HttpClient | InUse;

/** A sign-in started: its consent page, the state that finishes it, and when it runs out. */
export interface Started {
  readonly attempt: string;
  readonly url: string;
  readonly state: string;
  /** Epoch ms: past it, the callback is refused as expired and the attempt is forgotten. */
  readonly expiresAt: number;
  /** How many pages of the provider the press goes through at most, each with that long. */
  readonly pages: number;
}

export interface SignInsShape {
  /**
   * Start a sign-in and return the address of the consent page. It asks for what `service`,
   * the services named in `turnOn` and those the account already has on need.
   */
  readonly begin: (
    service: Service,
    account: string,
    turnOn?: readonly string[],
    /** For a service whose address is each account's own: a new account's site. */
    site?: string,
    /** Whether the name was given rather than made by connect (`named` on a new account). */
    named?: boolean,
    /** A renewal: the account and only what it has on, refused for anything else (start). */
    renew?: boolean,
    /** The name the person confirmed replacing a key under, for the declared copy (Attempt). */
    replaces?: string,
    /** The operator's client to sign in with, by connect's ref (start). */
    clientRef?: string
  ) => Effect.Effect<string, SignInFailed, AccountsEnv | CurrentSettings>;
  /**
   * `begin`, answering also the sign-in's `state` and when it runs out (epoch ms), for a sign-in
   * whose consent page opens somewhere connect looks after (iii's browser) rather than a link.
   */
  readonly start: (
    service: Service,
    account: string,
    turnOn?: readonly string[],
    site?: string,
    named?: boolean,
    /**
     * The address the service sends the person back to, checked by the caller once and used for
     * everything else it does with the sign-in. Left out, connect's public address now.
     */
    base?: string,
    /**
     * A renewal ("sign in again"): the account exists and `service`, and anything in `turnOn`,
     * is already on for it. Anything else is refused, so a renewal never asks for more than the
     * account holds, whatever its caller sent.
     */
    renew?: boolean,
    /** The name the person confirmed replacing a key under, for the declared copy (Attempt). */
    replaces?: string | Effect.Effect<string | undefined, never, AccountsEnv>,
    /**
     * The operator's client to sign in with, by connect's ref. Left out, an existing account signs
     * in with the client it is bound to, refused when that client is gone, and a new one with the
     * suite's default client.
     */
    clientRef?: string,
    confirmed?: string,
    /** The services the person left out for this account, kept once it finishes. */
    leftOut?: readonly string[]
  ) => Effect.Effect<Started, SignInFailed, AccountsEnv | CurrentSettings>;
  /**
   * Starts a sign-in whose token comes from elsewhere than a consent page (github-sign-in.ts):
   * `finish` waits for that token and saves the account as any sign-in's, or says why not.
   */
  readonly startByToken: (
    service: OAuthService,
    account: string,
    named: boolean,
    renew: boolean
  ) => Effect.Effect<
    {
      readonly attempt: string;
      /** What the token is to be asked for: all that the account's services need. */
      readonly scopes: readonly string[];
      readonly finish: (
        token: Effect.Effect<Redacted.Redacted, SignInFailed>
      ) => Effect.Effect<Finished, SignInFailed, FinishEnv>;
    },
    SignInFailed,
    AccountsEnv | CurrentSettings
  >;
  /**
   * Forget a sign-in that was started and will not be finished: its consent page never opened, or
   * `why` it ended, told to whoever follows it. Whether it still waited: one whose callback came is
   * being saved, and ends by itself.
   */
  readonly forget: (
    state: string,
    why?: Said
  ) => Effect.Effect<boolean, never, IIIWorker>;
  /**
   * Another sign-in connected the account this one waits for (`record`). One that was to make that
   * account can make it no more: it is forgotten, and whoever follows it hears that the account is
   * connected, or that not everything is as chosen in it. False for any that goes on: one that renews an account or
   * adds to it, and one for another account by now, as a later page of a press is.
   */
  readonly overtaken: (
    state: string,
    record: AccountRecord
  ) => Effect.Effect<boolean, never, IIIWorker>;
  /** The tab iii's browser opened for a sign-in: from now on only that tab finishes it. */
  readonly inTab: (
    state: string,
    tab: string
  ) => Effect.Effect<void, never, IIIWorker>;
  /**
   * Brings back a sign-in that connect kept and does not hold, as after a restart. `place` puts its
   * tab on record first: without it, an answer from anywhere could finish the sign-in. Answers the
   * service it is for when it brought one back, and `later` when nobody can say now.
   */
  readonly revive: (
    state: string | undefined,
    place: (
      here: NonNullable<Origin["here"]>,
      until: number
    ) => Effect.Effect<void>
  ) => Effect.Effect<Revived, never, IIIWorker | Operator>;
  /** Whether a sign-in's answer is being finished now: a second one of the same waits for it. */
  readonly finishing: (state: string | undefined) => boolean;
  /** The attempt a `state` belongs to, waiting or finished, for the way back to the console. */
  readonly attemptOf: (state: string | undefined) => string | undefined;
  /** Finish the sign-in the service sent the browser back for. */
  readonly finish: (
    params: Readonly<Record<string, string>>
  ) => Effect.Effect<Finished, SignInFailed, FinishEnv>;
}

export class SignIns extends Context.Service<SignIns, SignInsShape>()(
  "connect/SignIns"
) {}

/** What signing in needs: the OAuth server, the credentials, and the store a declared copy goes to. */
type SignInsNeed = Attempts | OAuth | Credentials | TokenStore;

// Keep the public callback separate from failure phrases, even if settings change during consent.
const mismatches = new WeakMap<SignInFailed, string>();
export const refusedRedirect = (error: SignInFailed) => mismatches.get(error);

/** The service whose app, registered by somebody, was refused a right. */
const shortOfRights = new WeakMap<SignInFailed, OAuthService>();
export const lacksRightsAt = (error: SignInFailed) => shortOfRights.get(error);

export const signInsLive: Layer.Layer<SignIns, never, SignInsNeed> =
  Layer.effect(
    SignIns,
    Effect.gen(function* signIns() {
      const oauth = yield* OAuth;
      const credentials = yield* Credentials;
      const store = yield* TokenStore;
      const states = yield* Attempts;
      const attempts = new Map<string, Attempt>();
      // Sign-ins that finished, kept until their window closes, so reloading the page the
      // service sent the browser back to shows the same result instead of "already used".
      const finished = new Map<
        string,
        {
          readonly attempt: string;
          readonly result: Finished;
          readonly until: number;
        }
      >();

      /** The states of sign-ins whose answer is being finished. */
      const busy = new Set<string>();

      const ownKey = yield* signInKey(store);
      /** Keeps a sign-in through a restart, when connect's own key can be had. */
      const keepStarted = Effect.fnUntraced(function* keeping(
        state: string,
        attempt: Attempt
      ) {
        const key = yield* ownKey;
        if (Option.isSome(key)) {
          yield* keepUnderWay(key.value, state, toKeep(attempt));
        }
      });

      /** The states of sign-ins used up, until when: none comes back from the store. */
      const spent = new Map<string, number>();

      const tidy = (at: number) => {
        for (const [state, until] of spent) {
          if (until <= at) {
            spent.delete(state);
          }
        }
        for (const [state, attempt] of attempts) {
          if (attempt.expiresAt <= at) {
            attempts.delete(state);
          }
        }
        for (const [state, done] of finished) {
          if (done.until <= at) {
            finished.delete(state);
          }
        }
      };

      const whoSignedIn = Effect.fnUntraced(function* whoSignedIn(
        service: Service,
        tokens: Tokens,
        clientId: string
      ) {
        const refused = (detail: Said) =>
          signInFailed(
            "service",
            say("sign-in.no-identity", { detail, service: nameOf(service) })
          );
        if (service.identity?.from === "withings") {
          return tokens.identity ?? (yield* refused(say("sign-in.no-answer")));
        }
        if (service.identity?.from === "id_token") {
          return (
            tokens.identity ?? (yield* refused(say("sign-in.invalid-id-token")))
          );
        }
        const answer = yield* whoIs(service, tokens.accessToken, clientId).pipe(
          Effect.mapError(() => refused(say("sign-in.no-answer")))
        );
        if (Option.isNone(answer)) {
          return yield* refused(say("sign-in.no-way-to-ask"));
        }
        const { identity, status } = answer.value;
        return identity ?? (yield* refused(statusSaid(status)));
      });

      const start = Effect.fn("signIn.start")(function* start(
        given: Service,
        account: string,
        turnOn?: readonly string[],
        site?: string,
        givenNamed?: boolean,
        base?: string,
        renew?: boolean,
        replaces?:
          | string
          | Effect.Effect<string | undefined, never, AccountsEnv>,
        givenClient?: string,
        confirmed?: string,
        leftOut?: readonly string[],
        going?: Going
      ) {
        yield* mayStart(given);
        yield* sweptFor(given).pipe(
          Effect.provideService(Credentials, credentials)
        );
        const named = givenNamed === true;
        if (!isOAuth(given)) {
          return yield* signInFailed(
            "not_set_up",
            say("sign-in.takes-key", { service: nameOf(given) })
          );
        }
        // Signed in to with a code on its row, never by a consent page of connect's own client.
        if (isGitHubCli(given)) {
          return yield* signInFailed(
            "not_set_up",
            say("declared.start-in-console", { service: nameOf(given) })
          );
        }
        const at = yield* Clock.currentTimeMillis;
        tidy(at);
        if (attempts.size >= MOST_ATTEMPTS) {
          return yield* signInFailed("busy", say("sign-in.busy"));
        }
        yield* tidySignIns(at);
        // Read first: what is taken out while the sign-in is being started counts as later.
        const leftOutThen = yield* leftOutAtStart(going, suiteOf(given));
        const plan = yield* signInPlan(
          given,
          account,
          turnOn,
          site,
          renew,
          givenClient
        );
        const { asked, chosen, clientRef, existing, service } = plan;
        const reviewed =
          confirmed === undefined
            ? undefined
            : yield* reviewTab(
                oauth,
                plan,
                account,
                base ?? (yield* publicUrl)
              );
        if (reviewed?.publicReview.confirm !== confirmed) {
          return yield* signInFailed("not_set_up", say("sign-in.unavailable"));
        }
        // Only a start that can go ahead gives an old account its id.
        const startedOn =
          existing === undefined ? undefined : yield* accountIdOf(existing);
        const needed = union(asked.map((member) => member.auth.scopes));
        const more = union(
          asked.map((member) => member.auth.more_scopes ?? [])
        ).filter((scope) => !needed.includes(scope));
        const { app_name: appName, sign_in_minutes: minutes } =
          yield* settings.get;
        const redirectUri = callbackUri(base ?? (yield* publicUrl));
        const state = oauth4webapi.generateRandomState();
        const verifier = oauth4webapi.generateRandomCodeVerifier();
        const started = yield* oauth
          .authorize({
            appName,
            more,
            redirectUri,
            scopes: needed,
            service,
            state,
            verifier,
            clientRef: reviewed?.ref ?? clientRef,
            hint: hintFor(plan, going),
          })
          .pipe(
            Effect.tapError((failure) =>
              Effect.logWarning(
                `sign-in not started: ${failure._tag === "OAuthNotSetUp" ? "no OAuth client" : failure.reason}`
              )
            ),
            Effect.mapError(notStarted(service))
          );
        if (reviewed !== undefined && elsewhere(reviewed, started)) {
          return yield* signInFailed("not_set_up", say("sign-in.unavailable"));
        }
        const page = pageAt(started.url);
        if (going !== undefined && strays(going, plan, page)) {
          return yield* signInFailed("not_set_up", say("sign-in.unavailable"));
        }
        // Spend a page's one-use Replace only after checking the confirmed destination.
        const replacing = Effect.isEffect(replaces)
          ? yield* replaces
          : replaces;
        const expiresAt = at + minutes * 60_000;
        const { later, progress: begunBefore, sofar } = going ?? firstOf(plan);
        const progress =
          begunBefore ?? (yield* states.start(given.id, expiresAt));
        yield* progress.until(expiresAt);
        const attempt: Attempt = {
          agents: yield* agentsAttempt(plan),
          origin: yield* StartedFrom,
          progress,
          account,
          clientId: started.clientId,
          clientRef: started.clientRef,
          named,
          expiresAt,
          leftOut,
          redirectUri,
          scopes: started.scopes,
          service,
          services: asked,
          renew: plan.renew,
          replace: replacing !== undefined,
          replaces: replacing,
          onPage: yield* BegunOnPage,
          site: chosen,
          startedOn,
          leftOutThen,
          onThen: existing === undefined ? [] : Object.keys(onOf(existing)),
          verifier,
          later,
          page,
          sofar,
        };
        attempts.set(state, attempt);
        yield* keepStarted(state, attempt);
        const begun: Started = {
          attempt: progress.id,
          pages: 1 + later.length,
          expiresAt,
          state,
          url: started.url,
        };
        return begun;
      });

      /**
       * What the record of a sign-in for agents says of whose it is and which tools it is for; nothing
       * for any other. Its account must still be there, the same person's, with something on that was
       * granted: read under the app's lock, as a removal ends what was saved before it.
       */
      const goesWith = Effect.fnUntraced(function* goesWith(
        { agents, service, site }: Attempt,
        granted: readonly string[],
        identity: AccountRecord["identity"]
      ) {
        if (agents === undefined) {
          return {};
        }
        const gone = signInFailed("expired", say("sign-in.agents-gone"));
        if (!(yield* agentsOn)) {
          return yield* signInFailed("not_set_up", say("sign-in.agents-off"));
        }
        const app = appSuite(suiteOf(service));
        const account = (yield* accountsOf(app)).find(
          (record) => record.account_id === agents.account_id
        );
        if (account === undefined) {
          return yield* gone;
        }
        if (!samePerson(account, { identity, site })) {
          return yield* signInFailed(
            "wrong_person",
            say("sign-in.wrong-person", { suite: suiteNameOf({ id: app }) })
          );
        }
        const on = onOf(account);
        const covered = Object.entries(coveredBy(agents.tools, granted)).filter(
          ([id]) => Object.hasOwn(on, id)
        );
        return covered.length === 0
          ? yield* gone
          : {
              tools_for: Object.fromEntries(covered),
              with_account: agents.account_id,
            };
      });

      /** Checks a finished sign-in against the account as it is now, and saves it. */
      const keep = Effect.fnUntraced(function* keep(
        attempt: Attempt,
        tokens: Tokens,
        granted: readonly string[],
        /** The services it turns on, the first of which said who signed in, and those it does not. */
        { cannot, first, left, on }: Turned,
        identity: Effect.Success<ReturnType<typeof whoSignedIn>>
      ) {
        const { service } = attempt;
        const forAgents = yield* goesWith(attempt, granted, identity);
        const suite = suiteOf(service);
        const others = yield* accountsOf(suite);
        const existing = others.find(
          (record) => record.account === attempt.account
        );
        // A renewal of an account removed while its consent page was open makes none again.
        const registered = (yield* membersOf(suite)).map(({ id }) => id);
        const listed = yield* listedWith(suite);
        const theirs = yield* madeByAnother(
          attempt,
          existing,
          { cannot, on },
          granted,
          identity.id
        );
        if (theirs !== undefined) {
          yield* savedAfterwards(
            Effect.gen(function* onElsewhere() {
              const all = yield* accountsOfPerson(suite, theirs);
              const beside = all.filter((other) => other.service !== suite);
              yield* settledFor([theirs], yield* onFor(beside));
            }),
            "cleared of what is on for the person in another suite"
          );
          return { at: undefined, record: theirs };
        }
        const theirAccounts = yield* accountsOfPerson(suite, {
          identity,
          site: attempt.site,
        });
        const out = [
          ...takenOut(attempt.leftOutThen, theirAccounts),
          ...goneOff(attempt, existing),
        ];
        const lost = lostSince(attempt, existing, registered, out);
        if (lost !== undefined) {
          return yield* signInFailed("expired", lost);
        }
        // A browser still signed in to the first account would connect it a second time
        // under the new name. Two names for one person also share one fate at the service.
        // Another sign-in for this name may have finished at another site meanwhile.
        if (existing !== undefined && existing.site !== attempt.site) {
          // Neither the site nor the person's label is said: only that it is another address.
          return yield* signInFailed("site", say("sign-in.other-site"));
        }
        const conflict = personConflict(
          others,
          attempt.account,
          identity.id,
          attempt.site
        );
        if (conflict?.kind === "wrong_person") {
          // No identity and no label is said: either may be the service's own words.
          return yield* signInFailed(
            "wrong_person",
            say("sign-in.wrong-person", { suite: suiteNameOf(service) })
          );
        }
        if (conflict?.kind === "already_connected") {
          return yield* signInFailed(
            "already_connected",
            say("sign-in.already-connected", {
              suite: suiteNameOf(service),
            })
          );
        }

        // Adding services never takes away one that is on: the account's own sign-in still works,
        // so it stands, and this one, which would turn that service off, is not kept.
        const wasOn = addsTo(attempt, existing) ? onOf(existing) : {};
        const wouldGo = left.filter(({ id }) => Object.hasOwn(wasOn, id));
        if (wouldGo.length > 0) {
          return yield* signInFailed(
            "declined",
            say("sign-in.would-turn-off", {
              need: say(
                wouldGo.length === 1 ? "sign-in.needs" : "sign-in.need"
              ),
              services: namesOf(wouldGo),
              suite: suiteNameOf(service),
            })
          );
        }

        const beside = theirAccounts.filter((other) => other.service !== suite);
        const onBeside = yield* onFor(beside);
        // Only now is it known who the new account is.
        const account =
          existing === undefined && isNamedNow(attempt)
            ? yield* nameFor(suite, identity.id, attempt.account)
            : attempt.account;
        const accountId = yield* accountIdOf(existing);
        const { expiry: saved, written } = yield* credentials
          .save(
            suite,
            account,
            attempt.clientId,
            { ...tokens, scopes: tokens.scopes.pipe(Option.as(granted)) },
            service.auth.rotating_refresh_tokens !== true,
            {
              accountId,
              existed: existing !== undefined,
              extras: yield* reviewExtras(suite, tokens.scopes, granted),
              oauth: {
                address: signsInAt(service.auth),
                clientRef: attempt.clientRef,
              },
            }
          )
          .pipe(
            Effect.tapError((failure) =>
              Effect.logError(`sign-in not saved: ${failure.reason}`)
            ),
            Effect.mapError(() =>
              signInFailed("store", say("sign-in.not-saved"))
            )
          );
        const connectedNow = yield* now;
        const record: AccountRecord = {
          account,
          account_id: accountId,
          began_at: connectedNow,
          checked_at: connectedNow,
          client_id: attempt.clientId,
          ...clientBinding(attempt.clientRef),
          connected_at: existing?.connected_at ?? connectedNow,
          ...saved,
          identity,
          ...identityBinding(first),
          ...forAgents,
          ...provedBy(first, connectedNow),
          ...signInBinding(service),
          ...namedBy(existing, attempt.named),
          ...pageMarkOf(attempt.onPage),
          ...(existing?.labels === undefined
            ? {}
            : { labels: existing.labels }),
          // Each service's token goes only to the address it was turned on for.
          on: Object.fromEntries(
            on.map((member) => [member.id, boundOf(member)])
          ),
          ...keptChoice(existing, {
            asked: attempt.services.map(({ id }) => id),
            leftOut: withTakenOut(
              keptOut(existing, attempt.leftOut, listed),
              attempt.leftOutThen,
              existing
            ),
            notFor: cannot.map(({ id }) => id),
            on: [...on.map(({ id }) => id), ...onBeside],
          }),
          renewed_at: connectedNow,
          scopes: granted,
          service: suite,
          ...(attempt.site === undefined ? {} : { site: attempt.site }),
          status: "connected",
        };
        // A renewal goes in only while the account is still the one it was checked against.
        yield* keepSignIn(
          {
            existing,
            grants: credentials,
            lostAs: "expired",
            renew: attempt.renew,
            renewed: renewedBy(attempt, existing, registered),
            service,
            written,
          },
          record
        );
        // What a question left waiting belongs to the sign-in for agents this one took the place of.
        yield* (yield* ToolWaiting).forget(record.with_account);
        yield* savedAfterwards(
          settledFor(
            beside,
            [...on, ...cannot].map(({ id }) => id)
          ),
          "said so on the person's other accounts"
        );
        // The first account of a suite is its default until someone chooses another.
        if (others.length === 0) {
          yield* savedAfterwards(setDefault(suite, account));
        }
        return { at: connectedNow, record };
      });

      const exchanged = Effect.fnUntraced(function* exchanged(
        attempt: Attempt,
        state: string,
        params: Readonly<Record<string, string>>
      ) {
        const { service } = attempt;
        return yield* oauth
          .exchange({
            clientId: attempt.clientId,
            clientRef: attempt.clientRef,
            params: callbackParams(params),
            redirectUri: attempt.redirectUri,
            service,
            state,
            verifier: attempt.verifier,
          })
          .pipe(
            Effect.tapError((failure) =>
              Effect.logWarning(`sign-in not finished: ${failure.reason}`)
            ),
            Effect.mapError((failure) => {
              const suite = suiteNameOf(service);
              if (failure._tag === "OAuthRejected") {
                if (failure.code === "access_denied") {
                  return signInFailed(
                    "declined",
                    say("sign-in.declined", { suite })
                  );
                }
                if (failure.code === "redirect_uri_mismatch") {
                  const error = signInFailed(
                    "service",
                    say("sign-in.redirect-mismatch", { suite })
                  );
                  mismatches.set(error, attempt.redirectUri);
                  return error;
                }
                // An app the worker registered by itself has no rights anybody could add.
                if (
                  failure.code === "invalid_scope" &&
                  attempt.clientRef !== undefined
                ) {
                  const error = signInFailed(
                    "service",
                    say("sign-in.app-lacks-rights", { suite })
                  );
                  shortOfRights.set(error, service);
                  return error;
                }
              }
              return signInFailed(
                "service",
                say("sign-in.not-completed", { suite })
              );
            })
          );
      });

      /** Saves what a finished sign-in's token opens, its declared copy with it. */
      const saveOpened = Effect.fnUntraced(function* saveOpened(
        attempt: Attempt,
        tokens: Tokens
      ) {
        const { service } = attempt;
        // A person may grant less than was asked; a service turns on only with all it needs.
        // What the answer says was granted is kept only where it was asked for.
        const granted = Option.match(tokens.scopes, {
          onNone: () => attempt.scopes,
          onSome: (said) =>
            askedOnly([...said, ...(tokens.shown ?? [])], attempt.scopes),
        });
        const given = attempt.services.filter((member) =>
          grants(member, granted, attempt.agents)
        );
        const left = attempt.services.filter(
          (member) => !given.includes(member)
        );
        const [asks] = given;
        if (asks === undefined) {
          return yield* signInFailed(
            "declined",
            say("sign-in.withheld", {
              need: say(left.length === 1 ? "sign-in.needs" : "sign-in.need"),
              services: namesOf(left),
              suite: suiteNameOf(service),
            })
          );
        }
        const identity = yield* whoSignedIn(asks, tokens, attempt.clientId);
        // The next grant of one press is for the person of the first.
        const { sofar } = attempt;
        if (sofar !== undefined && sofar.record.identity.id !== identity.id) {
          return yield* signInFailed(
            "wrong_person",
            say("sign-in.wrong-person", { suite: suiteNameOf(service) })
          );
        }
        const cannot = given.filter((member) =>
          cannotUse(member, identity.name)
        );
        const on = given.filter((member) => !cannot.includes(member));
        const [first] = on;
        if (first === undefined) {
          return yield* signInFailed(
            "declined",
            say("sign-in.not-for-account", { services: namesOf(cannot) })
          );
        }

        const suite = suiteOf(service);
        const kept = yield* keep(
          attempt,
          tokens,
          granted,
          { cannot, first, left, on },
          identity
        ).pipe(oneInApp(suite));
        const { at, record } = kept;
        // A declared service's copy, now: over a key kept elsewhere only with this attempt's
        // own consent. The sign-in stands whatever the copy comes to; the row says so.
        yield* copyPasted(
          service,
          record,
          // The person's yes was for the account they saw, too.
          record.account === attempt.account ? attempt.replaces : undefined
        ).pipe(
          Effect.provideService(TokenStore, store),
          Effect.provideService(Credentials, credentials),
          Effect.catchCause((cause) =>
            Effect.logWarning("its declared copy was not written", cause)
          )
        );
        if (at === undefined) {
          // The sign-in that made it announces it. Its token is the one kept, so whether the account
          // works is still only what a check of it says.
          yield* checkSoon(record);
          const has = onOf(record);
          const out = takenOut(attempt.leftOutThen, [record]);
          return {
            overtaken: true,
            record,
            service,
            ...without(
              left.filter(
                ({ id }) => !Object.hasOwn(has, id) && !out.includes(id)
              )
            ),
          } as const;
        }
        yield* savedAfterwards(
          announceConnected(
            suiteName(service),
            record,
            at,
            suite === service.id
              ? ""
              : ` for ${on.map((member) => member.name).join(", ")}`
          )
        );
        return { record, service, ...without(left) } satisfies Finished;
      });

      /** Finishes one page: its answer for a token, and the account the token opens. */
      const complete = Effect.fnUntraced(function* complete(
        attempt: Attempt,
        state: string,
        params: Readonly<Record<string, string>>
      ) {
        return yield* saveOpened(
          attempt,
          yield* exchanged(attempt, state, params)
        );
      });

      const startByToken = Effect.fn("signIn.startByToken")(
        function* startByToken(
          given: OAuthService,
          account: string,
          named: boolean,
          renew: boolean
        ) {
          yield* mayStart(given);
          const { asked, chosen, existing, service } = yield* signInPlan(
            given,
            account,
            undefined,
            undefined,
            renew
          );
          const expiresAt =
            (yield* Clock.currentTimeMillis) + BY_TOKEN_MINUTES * 60_000;
          const suite = suiteNameOf(service);
          const progress = yield* states.start(given.id, expiresAt, undefined, {
            timeout: say("pin-sign-in.expired", { suite }),
          });
          const attempt: Attempt & { expiresAt: number } = {
            account,
            clientId: service.auth.client.type,
            clientRef: undefined,
            expiresAt,
            later: [],
            leftOut: undefined,
            named,
            onPage: yield* BegunOnPage,
            // Nothing of it is kept: a code that waits is asked for again after a restart.
            origin: {},
            page: "",
            progress,
            redirectUri: "",
            renew,
            replace: false,
            replaces: undefined,
            scopes: union(asked.map(({ auth }) => askedScopes(auth))),
            service,
            services: asked,
            site: chosen,
            sofar: undefined,
            startedOn:
              existing === undefined ? undefined : yield* accountIdOf(existing),
            leftOutThen: yield* leftOutInApp(suiteOf(service)),
            onThen: existing === undefined ? [] : Object.keys(onOf(existing)),
            verifier: "",
          };
          return {
            attempt: progress.id,
            scopes: attempt.scopes,
            finish: (token: Effect.Effect<Redacted.Redacted, SignInFailed>) =>
              token.pipe(
                Effect.flatMap((accessToken) =>
                  whileSaving(
                    attempt,
                    saveOpened(attempt, {
                      accessToken,
                      expiresIn: Option.none(),
                      refreshToken: Option.none(),
                      scopes: Option.none(),
                    })
                  )
                ),
                crashedAsNotSaved(
                  signInFailed("store", say("sign-in.not-saved"))
                ),
                Effect.tapError((failure) =>
                  progress.failed(fromSaid(failure))
                ),
                Effect.tap(({ record }) => progress.done(record.account))
              ),
          };
        }
      );

      /**
       * The next grant of a press, for the same person and under the same name where that is free.
       * One that cannot start is passed over: what was connected before it stays.
       */
      const goOn = Effect.fnUntraced(function* goOn(
        attempt: Pick<
          Attempt,
          | "clientRef"
          | "later"
          | "leftOutThen"
          | "onPage"
          | "origin"
          | "page"
          | "progress"
          | "redirectUri"
        >,
        before: Finished
      ) {
        const lacking = [...before.lacking];
        for (const [index, wanted] of attempt.later.entries()) {
          const standing = yield* standingOf(
            before.record,
            attempt.leftOutThen
          );
          const group = wanted.filter(
            ({ id }) => standing?.out.includes(id) !== true
          );
          const [first] = group;
          if (first === undefined) {
            continue;
          }
          const sofar: Finished = { ...before, ...without(lacking) };
          const opened = yield* nameOfNext(suiteOf(first), sofar.record).pipe(
            Effect.flatMap((name) =>
              start(
                first,
                name,
                group.map(({ id }) => id),
                undefined,
                // Named by the person only if they named the account it goes with.
                before.record.named === true,
                baseOf(attempt.redirectUri),
                false,
                undefined,
                attempt.clientRef,
                undefined,
                undefined,
                {
                  later: attempt.later.slice(index + 1),
                  leftOutThen: attempt.leftOutThen,
                  page: attempt.page,
                  progress: attempt.progress,
                  sofar,
                }
              )
            ),
            // A state worker that went away meanwhile: what was connected before stands.
            crashedAsNotSaved(
              signInFailed("store", say("sign-in.unavailable"))
            ),
            Effect.provideService(BegunOnPage, attempt.onPage),
            Effect.provideService(StartedFrom, attempt.origin),
            Effect.tapError((failure) =>
              Effect.logWarning(
                `the next sign-in of a press did not start: ${failure.reason}`
              )
            ),
            Effect.result
          );
          if (opened._tag === "Success") {
            const { expiresAt, state, url } = opened.success;
            const next: Next = {
              because: apartOf(suiteOf(first))?.because ?? "",
              expiresAt,
              name: suiteName(first),
              state,
              suite: suiteOf(first),
              url,
            };
            return { ...sofar, next };
          }
          if (isForAgents(suiteOf(first))) {
            // Its app has no client for agents, say: nothing of the account is off for that.
            lacking.push(...group);
            continue;
          }
          // Nobody was asked for these: they are said to be missing even while the store is away.
          lacking.push(
            ...((yield* noteLacking(
              sofar.record,
              group,
              attempt.leftOutThen
            )) ?? group)
          );
        }
        // A later page may have been open for long: what was missing by then may not be any more.
        const done: Finished = {
          ...before,
          ...without(
            yield* stillLacking(before.record, lacking, attempt.leftOutThen)
          ),
        };
        return done;
      });

      /**
       * Starts a press. One that adds only services of suites kept apart asks the provider for
       * those alone: the account's own grant, which has everything else ticked, stays as it is.
       */
      const press: (typeof SignIns.Service)["start"] = Effect.fnUntraced(
        function* press(
          given,
          account,
          turnOn,
          site,
          named,
          base,
          renew,
          replace,
          clientRef,
          confirmed,
          leftOut
        ) {
          const begin = start(
            given,
            account,
            turnOn,
            site,
            named,
            base,
            renew,
            replace,
            clientRef,
            confirmed,
            leftOut
          );
          if (!isOAuth(given) || !sharesApp(suiteOf(given)) || renew === true) {
            return yield* begin;
          }
          const leftOutThen = yield* leftOutInApp(suiteOf(given));
          const plan = yield* signInPlan(
            given,
            account,
            turnOn,
            site,
            renew,
            clientRef
          );
          const { existing, later } = plan;
          const on = existing === undefined ? {} : onOf(existing);
          if (
            existing?.status !== "connected" ||
            later.length === 0 ||
            !Object.hasOwn(on, given.id) ||
            plan.asked.some(({ id }) => !Object.hasOwn(on, id))
          ) {
            return yield* begin;
          }
          const address = base ?? (yield* publicUrl);
          const reviewed =
            confirmed === undefined
              ? undefined
              : yield* reviewTab(oauth, plan, account, address);
          if (reviewed?.publicReview.confirm !== confirmed) {
            return yield* signInFailed(
              "not_set_up",
              say("sign-in.unavailable")
            );
          }
          const endpoint = yield* oauth
            .authorizationEndpoint(plan.service)
            .pipe(Effect.mapError(notStarted(plan.service)));
          const page = pageAt(endpoint ?? "");
          const at = yield* Clock.currentTimeMillis;
          const progress = yield* states.start(given.id, at + STARTS_WITHIN_MS);
          const { next } = yield* goOn(
            {
              clientRef: reviewed?.ref ?? existing.client_ref,
              later,
              leftOutThen,
              onPage: yield* BegunOnPage,
              origin: yield* StartedFrom,
              page,
              progress,
              redirectUri: callbackUri(address),
            },
            { record: existing, service: given, ...without([]) }
          );
          if (next === undefined) {
            yield* states.forget(progress.id);
            return yield* signInFailed(
              "not_set_up",
              say("sign-in.unavailable")
            );
          }
          if (leftOut !== undefined) {
            const ids = yield* listedWith(suiteOf(given));
            yield* Effect.gen(function* choosing() {
              const theirs = yield* accountsOfPerson(
                existing.service,
                existing
              );
              // The page may still name as left out what is on by now, on whichever of these.
              const onNow = yield* onFor(theirs);
              yield* updateAccount(existing, (current) =>
                sameAccount(current, existing)
                  ? rechosen(current, {
                      asked: [],
                      // Taken out since it began, while its page was being started, it stays so.
                      leftOut: withTakenOut(
                        keptOut(current, leftOut, ids),
                        leftOutThen,
                        current
                      ),
                      on: [...Object.keys(onOf(current)), ...onNow],
                    })
                  : current
              );
              // Alone, so that what was on is still on when it is written.
            }).pipe(oneInApp(existing.service));
          }
          return {
            attempt: progress.id,
            pages: later.length,
            expiresAt: next.expiresAt,
            state: next.state,
            url: next.url,
          };
        }
      );

      /** Finishes one page of a press, and starts the next or ends it. */
      const settle = Effect.fnUntraced(function* settle(
        attempt: Attempt,
        state: string,
        params: Readonly<Record<string, string>>
      ) {
        const { sofar } = attempt;
        const outcome = yield* complete(attempt, state, params).pipe(
          crashedAsNotSaved(signInFailed("store", say("sign-in.not-saved"))),
          Effect.result
        );
        if (outcome._tag === "Failure" && sofar === undefined) {
          const error = outcome.failure;
          yield* attempt.progress.failed(
            fromSaid(error),
            refusedRedirect(error)
          );
          return yield* error;
        }
        // Later in a press nothing connected before is undone: what this one lacks stays off.
        const refused =
          outcome._tag === "Success"
            ? outcome.success.lacking
            : attempt.services;
        // While the store cannot say, all it did not give is named: better once too often than a press
        // that ends without a word of it.
        const lacks =
          sofar === undefined
            ? refused
            : ((yield* noteLacking(
                sofar.record,
                refused,
                attempt.leftOutThen
              )) ?? refused);
        const first = sofar ?? Result.getOrThrow(outcome);
        const went = yield* goOn(attempt, {
          ...first,
          ...without([...(sofar?.lacking ?? []), ...lacks]),
        });
        // One removed while a later page was open is not connected: what this page made is, if it did.
        const still =
          sofar === undefined || went.next !== undefined
            ? went.record
            : yield* asItIs(went.record);
        if (still === undefined && outcome._tag === "Failure") {
          const why = say("sign-in.removed-meanwhile", {
            suite: suiteNameOf(first.service),
          });
          yield* attempt.progress.failed(why);
          return yield* signInFailed("expired", why);
        }
        const { record: made, service: at } =
          still === undefined
            ? Result.getOrThrow(outcome)
            : { record: still, service: went.service };
        const result: Finished = { ...went, record: made, service: at };
        finished.set(state, {
          attempt: attempt.progress.id,
          result,
          until: attempt.expiresAt,
        });
        if (result.next === undefined) {
          const { record, service, withheld } = result;
          // What a later page did not give was noted after the account was announced: said again, so
          // every open page reads it.
          if (
            withheld.length > 0 &&
            (sofar !== undefined || attempt.later.length > 0)
          ) {
            // Only an open page is told that connect's own service was not given.
            const told = result.lacking.flatMap(({ id, name }) =>
              isOwnId(id) ? [] : [name]
            );
            // By the title it had then: a rename since tells every open page by itself.
            yield* savedAfterwards(
              told.length === 0
                ? rereadPages
                : sayWithout(suiteName(service), went.record, told)
            );
          }
          yield* attempt.progress.done(record.account);
        }
        return result;
      });

      /** Takes a sign-in that waits away for good: a restart brings back none that is. */
      const drop = Effect.fnUntraced(function* drop(state: string) {
        const attempt = attempts.get(state);
        attempts.delete(state);
        spent.set(state, spentUntil(yield* Clock.currentTimeMillis, attempt));
        yield* forgetSignIn(state);
        return attempt;
      });

      /** Whether connect knows this sign-in: it waits, or was used up. */
      const known = (state: string) =>
        attempts.has(state) || spent.has(state) || finished.has(state);

      /** The states being brought back now: a second copy of the answer asks again. */
      const reviving = new Set<string>();
      const bringBack = Effect.fnUntraced(function* bringBack(
        state: string,
        place: Parameters<typeof SignIns.Service.revive>[1]
      ) {
        const found = yield* keptSignIn(
          ownKey,
          state,
          yield* Clock.currentTimeMillis
        );
        if (found === "no_answer") {
          return LATER;
        }
        const kept = Option.getOrUndefined(found);
        // Used up or forgotten while it was read.
        if (kept === undefined || known(state)) {
          return UNKNOWN;
        }
        const at = yield* Clock.currentTimeMillis;
        // One that ran out is followed for a moment too: its page and its console hear that it did.
        const progress = yield* states.start(
          kept.follows,
          Math.max(kept.expiresAt, at + STARTS_WITHIN_MS),
          kept.attempt
        );
        const { console, here, link } = kept.origin;
        yield* states.cameFrom(
          progress.id,
          listedConsole((yield* Operator).consoles, console)
        );
        if (link !== undefined) {
          yield* states.alsoAs(link, progress.id);
        }
        const attempt = fromKept(kept, progress);
        if (attempt === undefined) {
          return UNKNOWN;
        }
        if (here !== undefined) {
          yield* place(here, kept.expiresAt);
        }
        attempts.set(state, attempt);
        return { is: "back" as const, service: kept.service.id };
      });
      const revive = (
        state: string,
        place: Parameters<typeof SignIns.Service.revive>[1]
      ) =>
        Effect.suspend(() => {
          if (reviving.has(state)) {
            return Effect.succeed(LATER);
          }
          reviving.add(state);
          return bringBack(state, place).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                reviving.delete(state);
              })
            )
          );
        });

      /** Uses a sign-in up before its answer is, and refuses one that ran out or was used. */
      const used = Effect.fnUntraced(function* used(
        attempt: Attempt,
        state: string,
        at: number
      ) {
        const mine = yield* useUp(state);
        // One held in memory is used once whatever the store says: it is taken out of there again
        // once it is saved.
        const free = attempt.revived !== true || mine === "yes";
        if (!free || attempt.expiresAt <= at) {
          const why = say("sign-in.expired");
          yield* attempt.progress.failed(why);
          return yield* signInFailed("expired", why);
        }
        return mine;
      });

      return SignIns.of({
        begin: (
          given,
          account,
          turnOn,
          site,
          named,
          renew,
          replace,
          clientRef
        ) =>
          start(
            given,
            account,
            turnOn,
            site,
            named,
            undefined,
            renew,
            replace,
            clientRef
          ).pipe(
            Effect.map((started) => started.url),
            seeingOwn
          ),
        forget: (state, why) =>
          Effect.gen(function* forget() {
            // Its answer came: it is being saved, or ended by itself.
            if (!attempts.has(state) && spent.has(state)) {
              return false;
            }
            const attempt = yield* drop(state);
            if (attempt !== undefined && why !== undefined) {
              yield* attempt.progress.failed(why);
            }
            return true;
          }),
        overtaken: (state, record) =>
          Effect.gen(function* overtaken() {
            const attempt = attempts.get(state);
            if (
              attempt === undefined ||
              attempt.startedOn !== undefined ||
              attempt.account !== record.account ||
              suiteOf(attempt.service) !== record.service
            ) {
              return false;
            }
            yield* drop(state);
            const suite = suiteNameOf(attempt.service);
            if (record.site !== attempt.site) {
              yield* attempt.progress.failed(say("sign-in.other-site"));
              return true;
            }
            const asChosen = yield* madeAsChosen(attempt, record).pipe(
              // Alone, so that what was on is still on when the choice is written.
              oneInApp(record.service),
              Effect.catchDefect((defect) =>
                Effect.logWarning(
                  `what another sign-in made could not be read: ${failureKind(Cause.fail(defect))}`
                ).pipe(Effect.as(false))
              )
            );
            yield* asChosen
              ? attempt.progress.done(record.account)
              : attempt.progress.failed(say("sign-in.overtaken", { suite }));
            return true;
          }),
        attemptOf: (state = "") =>
          attempts.get(state)?.progress.id ?? finished.get(state)?.attempt,
        finishing: (state = "") => busy.has(state),
        inTab: (state, tab) =>
          Effect.gen(function* inTab() {
            const attempt = attempts.get(state);
            if (attempt?.origin.here === undefined) {
              return;
            }
            attempt.origin = {
              ...attempt.origin,
              here: { ...attempt.origin.here, tab },
            };
            yield* keepStarted(state, attempt);
            // Its answer came while it was being written: it is used up, and stays so.
            if (attempts.get(state) !== attempt) {
              yield* forgetSignIn(state);
            }
          }),
        revive: (state, place) =>
          state === undefined || !STATE.test(state) || known(state)
            ? Effect.succeed(UNKNOWN)
            : revive(state, place),
        // A person's press, or what comes back of it: connect's own service is among what it is for.
        start: (...given) => press(...given).pipe(seeingOwn),
        startByToken,
        finish: Effect.fn("signIn.finish")(function* finish(params) {
          const at = yield* Clock.currentTimeMillis;
          const state = params.state ?? "";
          const before = finished.get(state);
          if (before !== undefined) {
            const again: Finished = { ...before.result, again: true };
            return again;
          }
          const attempt = attempts.get(state);
          // One use: whatever happens next, this link cannot finish a sign-in again.
          attempts.delete(state);
          tidy(at);
          if (attempt === undefined) {
            return yield* signInFailed("expired", say("sign-in.expired"));
          }
          busy.add(state);
          spent.set(state, spentUntil(at, attempt));
          return yield* used(attempt, state, at).pipe(
            Effect.flatMap((mine) =>
              settle(attempt, state, params).pipe(
                // Refused or not: it is over, and a restart brings back none that is.
                Effect.ensuring(
                  mine === "no_answer" ? forgetSignIn(state) : Effect.void
                )
              )
            ),
            Effect.ensuring(
              Effect.sync(() => {
                busy.delete(state);
              })
            )
          );
        }, seeingOwn),
      });
    })
  );
