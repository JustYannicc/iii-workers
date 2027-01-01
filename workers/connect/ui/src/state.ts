// The page's state, reads and calls, as Effect atoms: no React here, so tests read them directly.
// Every call goes through connect's own contracts (src/contracts.ts), typed failures included;
// the pure modules (suites.ts, waiting.ts, sign-in-tab.ts) say what is shown and what a click does.
import type { LiveAnnouncement } from "@iii-dev/console-ui";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { constUndefined } from "effect/Function";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import {
  AtomRegistry,
  getResult,
  toStream,
} from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  action,
  changes,
  consoleRuntime,
  events,
  live,
  noAnswer,
  query,
  requireConnected,
  tabReturn,
  visit,
} from "iii-effect-ui";
import { call, reconnects } from "iii-effect/client";
import type { CallOptions, IIIWorker } from "iii-effect/client";
import { CallFailed } from "iii-effect/contract";

import {
  accountAttempt,
  accountChanged,
  accountsFromVault,
  attemptEnded,
  checkAccount,
  checksFinished,
  inputChanged,
  signInEnded,
  importAccount,
  labelAccount,
  leaveOutServices,
  chooseAgentsWay,
  agentsWaySeen,
  linkKey,
  linkNewKey,
  addClient,
  clientsChanged,
  connectionsChanged,
  listClients,
  listConnections,
  limitsChanged,
  listLimits,
  keeperSettingsChanged,
  stepsWorkersChanged,
  listSiteIcons,
  siteIconsChanged,
  McpAccountRefused,
  McpServerRefused,
  mcpServersAdd,
  mcpServersRemove,
  mcpServersDismiss,
  mcpAccountsAdd,
  mcpAccountsChanged,
  mcpAccountsCheck,
  mcpAccountsList,
  mcpAccountsManage,
  mcpAccountsRemove,
  mcpAccountsRename,
  mcpAccountsSignIn,
  mcpAccountsSignOut,
  mcpClientsMakeOwn,
  mcpClientsRevoke,
  serviceRegistration,
  removeAccount,
  removeInput,
  removeService,
  renameAccount,
  replaceConsent,
  updateClient,
  removeClient,
  setClient,
  setDefaultAccount,
  setInput,
  codeSignIn,
  signIn,
  signInTab,
  SignInFailed,
  signInHereFn,
  signInReadiness,
  webCancelFn,
  webCheckFn,
  webContinueFn,
  webDiscardFn,
  webSignInFn,
} from "../../src/contracts.ts";
import { serverName } from "../../src/mcp-names.ts";
import { accountNames, accountsAtApp, appNamesOf } from "./account-name.ts";
import { restoreChoice } from "./agents-way-changes.ts";
import { stillOut } from "./agents-way-words.ts";
import { agentRevoked, ownKeyMade } from "./agents.ts";
import { asShown } from "./as-shown.ts";
import { askedKey, stillSo } from "./asked-again.ts";
import type { AskedAgain, AskedAgains } from "./asked-again.ts";
import { untilEnded } from "./attempt-state.ts";
import { bothWays, readAs, saying } from "./both-ways.ts";
import type { BothWays } from "./both-ways.ts";
import { inQuestion, ofService } from "./called.ts";
import { askedSeveral } from "./choices.ts";
import { vouched, withNext } from "./declared.ts";
import { NEEDS } from "./ends-words.ts";
import {
  attemptWords,
  causeWords,
  signInOver,
  signInLost,
  signInUnread,
  APP_LACKS_RIGHTS,
  GENERIC,
  inWords,
  leavesLast,
  NEW_IS_NO_GOOD,
  NOT_CONNECTED,
  NOT_FINISHED,
  hereNoteWords,
  notHereWords,
  saidBothWays,
  saidOf,
  SaidHere,
  signInEndedWords,
  signInExpired,
} from "./failure-words.ts";
import type { Failure } from "./failure-words.ts";
import {
  CHECK_NOW,
  checkKeeper,
  keeperFresh,
  keeperShown,
  isVault,
  reportsVault,
  vaultStatus,
} from "./keeper.ts";
import { forNextVisit, isOld, keepingOnly } from "./last-visit.ts";
import { calledIn, rowOf, whoAloud } from "./look.ts";
import type { UsesChange } from "./manage.ts";
import {
  connectedWords,
  endedWords,
  finishedSignIn,
  manualRefusal,
  nextLabel,
  refusalWords,
  mcpAloud,
} from "./mcp-accounts.ts";
import {
  dismissed,
  NO_ANSWER,
  NOT_THROUGH,
  serverRefusal,
} from "./mcp-server-words.ts";
import type { Installation, ToolInUse } from "./page-lists.ts";
import {
  accountsForPage,
  agentsForPage,
  servicesForPage,
} from "./page-lists.ts";
import { calledAgain, renamedTo, withoutPersonal } from "./personal.ts";
import { openProvider, reviewProvider } from "./provider-tab.ts";
import type { ConfirmProvider, ProviderCheck } from "./provider-tab.ts";
import { rememberConfirmation } from "./redirect-confirmation.ts";
import type { Removing } from "./removing.ts";
import {
  openSignIn,
  openSignInHere,
  openWebSignIn,
  signInHereOf,
  webSignInOf,
} from "./sign-in-tab.ts";
import type {
  HereSignIns,
  Opener,
  Panels,
  SignInHereInput,
  SignInLinks,
  WebSignInInput,
  WebSignIns,
} from "./sign-in-tab.ts";
import {
  knownWho,
  signInServiceOf,
  signInsOf,
  webServiceOf,
} from "./suites.ts";
import type {
  Account,
  AccountRow,
  Action,
  AppInput,
  Mutable,
  ProviderReview,
  SignInInput,
  Snapshot,
  SuiteRow,
} from "./suites.ts";
import { accountOf, noWaits, triedBefore, waits } from "./waiting.ts";
import type { WaitAction, WaitState, Waiting } from "./waiting.ts";
import { webBlock } from "./web-readiness.ts";
import type { WebOptions, WebReadiness } from "./web-readiness.ts";

// Nobody may observe these two, but neither answer holds a secret, so both are kept for the next
// visit: figures and times by the account's name, and the sites' own pictures.
export const serviceLimits = query(
  listLimits,
  {},
  [tabReturn, limitsChanged, accountChanged],
  { remember: true }
);

/** The limits with the time they came: a page left open goes on from there. */
export const limitsSaid = Atom.make((get) => ({
  at: Date.now(),
  snapshot: Option.getOrUndefined(AsyncResult.value(get(serviceLimits))),
}));

export const siteIcons = query(
  listSiteIcons,
  {},
  [serviceRegistration, removeService, siteIconsChanged],
  { remember: true }
);

export const iconSources = Atom.make((get) => {
  const read = Option.getOrUndefined(AsyncResult.value(get(siteIcons)));
  return new Map(
    read?.icons.map(({ service, png_base64 }) => [
      service,
      `data:image/png;base64,${png_base64}`,
    ])
  );
});

/**
 * The functions whose calls change what the page shows; it reads again when any of them runs,
 * in this tab, another tab or a sign-in finishing in the browser. on-changed is the one that
 * matters most: connect raises it when a sign-in finishes, an account needs a person, or one is
 * removed. A function that takes a pasted secret cannot be observed: connect raises an event for
 * what it changed (on-changed for a key, clientsChanged for an app).
 */
export const CHANGES = [
  accountChanged,
  checkAccount,
  checksFinished,
  setDefaultAccount,
  renameAccount,
  labelAccount,
  leaveOutServices,
  chooseAgentsWay,
  agentsWaySeen,
  removeAccount,
  importAccount,
  serviceRegistration,
  removeService,
  setClient,
  removeClient,
  clientsChanged,
  linkKey,
  inputChanged,
] as const;

// The list reads ask the engine which workers run and read state. Some wait a few seconds for a worker:
// for its steps, its command-line tools or what it declares. Whether an account is used, a worker's key
// works or a service works without an account, no list waits for.
const READ_TIMEOUT = "20 seconds";

const READ: CallOptions = { timeout: READ_TIMEOUT };

/**
 * What also changes the lists though the page does not read again on it: the functions that take a
 * pasted secret or say whom an input is for, which nobody may observe (connect raises on-changed for
 * what they did), and those that start a sign-in or ask how it stands,
 * since it can end once the page is closed. Lists read before one of them are not shown on the next
 * visit, so nothing the person did here comes back undone.
 */
const OUTDATES = [
  accountAttempt,
  addClient,
  codeSignIn,
  linkNewKey,
  removeInput,
  setInput,
  signIn,
  signInHereFn,
  signInTab,
  updateClient,
  webCancelFn,
  webCheckFn,
  webContinueFn,
  webDiscardFn,
  webSignInFn,
] as const;

/**
 * The lists, read together whenever one of CHANGES runs: one set of observers for the page, and
 * never a fresh list beside a stale one. This visit's whole, or before they are there what was kept
 * of the last one's.
 */
export const snapshot = keepingOnly(
  forNextVisit,
  () =>
    inWords(
      Effect.all(
        {
          accounts: call(accountsForPage, {}, READ),
          clients: call(listClients, {}, READ),
          services: call(servicesForPage, {}, READ),
        },
        { concurrency: 3 }
      )
    ).pipe(
      Effect.map(({ accounts, clients, services }): Snapshot => {
        const data: Mutable<Snapshot> = {
          accounts: accounts.accounts,
          clients: clients.clients,
          ...services.listed,
        };
        if (services.unavailable.workers.length > 0) {
          data.unavailable = services.unavailable.workers;
        }
        return data;
      })
    ),
  CHANGES,
  { outdatedBy: OUTDATES, remember: "lists", unavailable: leavesLast }
);

/** Whether the lists are still those of the last visit: nothing is asked about them, or done. */
export const listsAreOld = Atom.make((get) => isOld(get(snapshot), get(visit)));

/**
 * The accounts an agent connected from the person's password vault. A read of its own: no check
 * changes it, and the lists are shown without it. An item's name is nothing to keep for the next visit.
 */
export const vaultAccounts = live(
  () =>
    inWords(call(accountsFromVault, {}, READ)).pipe(
      Effect.map(({ accounts }) => accounts)
    ),
  [accountChanged, renameAccount]
);

export const installed = live(
  () => inWords(call(listConnections, {}, READ)),
  [connectionsChanged, keeperSettingsChanged, stepsWorkersChanged],
  { remember: "apps", unavailable: leavesLast }
);

type VaultState = NonNullable<Installation["status"]>;

// Both paths update the fallback row before reading the app's listing. Only a
// button press requests a fresh check. Either read can fail.
export const checkInstalledVault = consoleRuntime.fn<"settings" | undefined>()(
  (source) =>
    Effect.gen(function* refreshVault() {
      const registry = yield* AtomRegistry;
      registry.set(checkKeeper, source === "settings" ? {} : CHECK_NOW);
      const answer = yield* getResult(registry, checkKeeper, {
        suspendOnWaiting: true,
      }).pipe(Effect.option);
      registry.refresh(installed);
      return (
        Option.isSome(answer) &&
        (source === "settings" || vaultStatus(answer.value) !== undefined)
      );
    })
);

/**
 * Waits until the workers a list tells of have answered anew (`asked`), and reads the list again.
 * Whether it answered.
 */
const readingAgain = <A, E, B, F>(
  asked: Effect.Effect<B, F, IIIWorker>,
  list: Atom.Atom<AsyncResult.AsyncResult<A, E>>
) =>
  consoleRuntime.fn<undefined>()(() =>
    Effect.gen(function* readAgain() {
      const registry = yield* AtomRegistry;
      // Swallowed on purpose: the list's own read says what fails.
      yield* Effect.ignore(asked);
      registry.refresh(list);
      const answer = yield* getResult(registry, list, {
        suspendOnWaiting: true,
      }).pipe(Effect.option);
      return Option.isSome(answer);
    })
  );

/** For an app with a key of its own. */
export const checkInstalled = readingAgain(
  call(listConnections, { fresh: true }, READ),
  installed
);

/** For what of a service works without an account. */
export const checkWithout = readingAgain(
  call(servicesForPage, { delivery: false, fresh: true }, READ),
  snapshot
);

// The listing reads a cached status (a vault is remembered for minutes). A
// fresh answer that disagrees replaces its state until anything changes again; the
// listing's sentence describes the cached state, so it goes with it.
const withFresh = (
  apps: readonly Installation[],
  fresh: VaultState | undefined
): readonly Installation[] =>
  fresh === undefined
    ? apps
    : apps.map((app) =>
        isVault(app) &&
        app.status !== undefined &&
        app.status.state !== fresh.state
          ? { ...app, status: fresh }
          : app
      );

const freshVaultState = Atom.make((get): VaultState | undefined => {
  const read = get(keeperFresh);
  if (read === undefined || !AsyncResult.isSuccess(read)) {
    return;
  }
  return vaultStatus(read.value);
});

const NO_TOOLS: readonly ToolInUse[] = [];

// An app that reports its own availability needs no separate vault probe on load.
export const installations = Atom.make((get) => {
  const read = get(installed);
  const listed = Option.getOrUndefined(AsyncResult.value(read));
  const apps = withFresh(listed?.workers ?? [], get(freshVaultState));
  const fallback =
    reportsVault(apps) || AsyncResult.isInitial(read)
      ? undefined
      : get(keeperShown);
  const keeper =
    fallback === undefined
      ? undefined
      : AsyncResult.match(fallback, {
          onInitial: constUndefined,
          onFailure: () => null,
          onSuccess: ({ value }) => value,
        });
  return {
    apps,
    failed: AsyncResult.isFailure(read),
    keeper,
    // An older connect says nothing of tools.
    tools: listed?.tools ?? NO_TOOLS,
  };
});

// mcp-client's sign-in ends in a tab of its own. Connect says when it changed something; a
// sign-in that ends in a tab this page never hears of is seen when the person comes back.
const mcpList = query(
  mcpAccountsList,
  {},
  [
    tabReturn,
    attemptEnded,
    mcpAccountsChanged,
    mcpAccountsRemove,
    mcpAccountsSignOut,
    stepsWorkersChanged,
  ],
  // It says how each account's sign-in stands, which is never taken from an earlier visit.
  { ...READ, remember: false }
);

const mcpWorkers = consoleRuntime.atom(changes([stepsWorkersChanged]));

// The engine can announce a connection before mcp-client finishes loading
// configuration and registers its lists. Recheck an unavailable answer once.
// A newer event interrupts the delay and a newer read supersedes the answer.
const refreshMcpList = consoleRuntime.atom((get) => {
  if (!AsyncResult.isSuccess(get(mcpWorkers))) {
    return Effect.void;
  }
  return Effect.gen(function* afterRegistration() {
    yield* Effect.sleep("2 seconds");
    const current = yield* get.resultOnce(mcpList, { suspendOnWaiting: true });
    if (
      current.manual_status === "cant_check" ||
      // A client that is just starting does not let connect manage accounts yet.
      current.services.some(
        ({ mcp_client }) =>
          mcp_client === "cant_check" || mcp_client === "not_managing"
      )
    ) {
      get.refresh(mcpList);
    }
  });
});

export const mcpAccountRows = Atom.transform(mcpList, (get, list) => {
  get.mount(refreshMcpList);
  return get(list);
});

// A key is made on connect's own page, in another tab, so the list is read again when the person
// comes back to this one, as well as after a Revoke.
/** The clients of iii's MCP door, read again whenever one may have been made or was taken back. */
export const mcpClients = live(
  () => inWords(call(agentsForPage, {}, READ)),
  [tabReturn, mcpClientsRevoke, mcpClientsMakeOwn]
);

/** Why a read failed, in connect's words or the page's own (failure-words.ts). */
const failureText = <A, E extends Failure>(
  result: AsyncResult.AsyncResult<A, E>
): string | null =>
  AsyncResult.isFailure(result) ? causeWords(result.cause) : null;

/** What the page shows: both lists once read (the last good read while one fails), and why the last read failed. */
export interface Shown {
  readonly data: Snapshot | null;
  readonly error: string | null;
}

/** The snapshot as the page shows it; refreshing it reads the lists and the rows' readiness again. */
export const shown = Atom.readable(
  (get): Shown => {
    const result = get(snapshot);
    const data = Option.getOrNull(AsyncResult.value(result));
    const error = failureText(result);
    // A read starting again changes nothing shown: keep the same value, so nothing redraws.
    const previous = Option.getOrUndefined(get.self<Shown>());
    return previous?.data === data && previous.error === error
      ? previous
      : { data, error };
  },
  (refresh) => {
    refresh(snapshot);
    refresh(webReadiness);
    refresh(hereAnswers);
  }
);

// Kept alive, the three atoms below outlast the components that read them (a suite's row drawn
// again keeps its problem and its sign-in in flight), but not the page: ConsolePage's registry is
// made when the page opens and disposed when it closes, and every atom with it.

/** What the page last said out loud, for its live region. */
export const announcement = Atom.make<Announced | null>(null).pipe(
  Atom.keepAlive
);

/** What the page said, with the reading for each mode of the console. */
export type Announced = Omit<LiveAnnouncement, "text"> & {
  readonly text: BothWays;
};

/** The next one, word for word. */
const nextSaid = (previous: Announced | null, text: BothWays): Announced => ({
  seq: (previous?.seq ?? 0) + 1,
  text,
  urgency: "polite",
});

/** The next one, of which no email and no phone number is said on a stream or a shared screen. */
const nextAnnouncement = (
  previous: Announced | null,
  text: BothWays
): Announced =>
  nextSaid(
    previous,
    bothWays((onStream) => {
      const words = readAs(text, onStream);
      return onStream ? withoutPersonal(words) : words;
    })
  );

/** Says a sentence out loud, for a change the page shows without a word of its own. */
export const announce = Atom.writable(
  () => null,
  (ctx, text: BothWays) => {
    ctx.set(announcement, nextAnnouncement(ctx.get(announcement), text));
  }
);

/** A service's accounts with their names, as its row has them; none before they were read. */
const namedIn = (
  read: AsyncResult.AsyncResult<Snapshot, unknown>,
  suite: string
) => {
  if (!AsyncResult.isSuccess(read)) {
    return { accounts: [], name: "Account" };
  }
  const members = read.value.services.filter((each) => each.suite === suite);
  const name = members[0]?.suite_name ?? "Account";
  const peers = read.value.accounts.filter((each) => each.service === suite);
  const { accounts: all, services } = read.value;
  const atApp = accountsAtApp(members, services, all);
  const accounts = peers.map((each) => ({
    ...appNamesOf(atApp),
    account: each.account,
    connectedAt: each.connected_at,
    ...accountNames(each, name, members, peers, atApp),
    place: each.site,
    ...(each.title !== undefined && { title: each.title }),
  }));
  return { accounts, name };
};

/**
 * What an account's row calls it, from the lists the page last read, for what is said out loud.
 * Undefined when the page has not read that account yet, and empty where it has no name.
 */
const whoIn = (
  read: AsyncResult.AsyncResult<Snapshot, unknown>,
  suite: string,
  account: string
): BothWays | undefined => {
  const { accounts, name } = namedIn(read, suite);
  const found = accounts.find((each) => each.account === account);
  return (
    found &&
    // An account nobody named is shown as its service, which the message names already.
    saying(whoAloud({ accounts }, found), (who) => (who === name ? "" : who))
  );
};

/** Which account a message is about, where its service has several; undefined where it has one. */
const whichIn = (
  read: AsyncResult.AsyncResult<Snapshot, unknown>,
  suite: string,
  account: string | undefined
): BothWays | undefined => {
  const { accounts } = namedIn(read, suite);
  // As its row shows it; connect's own name for it can be made from an email.
  return account === undefined ||
    accounts.length < 2 ||
    !accounts.some((each) => each.account === account)
    ? undefined
    : bothWays(
        (onStream) => calledIn({ accounts, live: onStream }, { account }).tag
      );
};

// Account events identify an account, not which tab finished. Use them as a fallback
// when the page cannot follow the specific attempt. For a web Reconnect, even a newer
// check can predate the click, so retry the attempt read instead.
const unreadable = Atom.family((_attempt: string) => Atom.make(false));

/** What an attempt's ending says that is no longer so once its account is connected. */
const UNTIL_CONNECTED = new Set(["sign-in.replaced", "sign-in.unconfirmed"]);

/** Where a row says one of those: for which account, and the sentence. */
interface SaidUntil {
  readonly account: string;
  readonly message: BothWays;
}
const untilConnected = Atom.make<Readonly<Record<string, SaidUntil>>>({}).pipe(
  Atom.keepAlive
);

/** Those rows once an attempt's ending is said on `suite`'s. */
const saidUntilConnected = (
  before: Readonly<Record<string, SaidUntil>>,
  suite: string,
  key: string,
  {
    account,
    message,
  }: { readonly account: string | undefined; readonly message: BothWays }
) => {
  const { [suite]: _earlier, ...others } = before;
  return account === undefined || !UNTIL_CONNECTED.has(key)
    ? others
    : { ...others, [suite]: { account, message } };
};

/** Attempts whose account connected while the page still waited for them: by another sign-in, too. */
const connectedMeanwhile = Atom.make<readonly string[]>([]).pipe(
  Atom.keepAlive
);

/** Why an attempt failed, in the page's words. */
const failedWords = (
  answer: Extract<
    Effect.Success<ReturnType<typeof untilEnded>>,
    { readonly state: "failed" }
  >,
  name: string,
  endedAs: (why: string, account: string | undefined) => string
) =>
  answer.reason.key === "sign-in.redirect-mismatch" &&
  answer.redirect_uri !== undefined
    ? `${name} refused the redirect URI. Check the allowed addresses for this client. This sign-in sent ${answer.redirect_uri}`
    : endedAs(answer.reason.key, answer.account);

/** `account` is connected: what its row said until then goes, unless it says something else by now. */
const nowConnected = (
  { read, write }: Reach,
  suite: string,
  account: string
) => {
  const until = read(untilConnected)[suite];
  const said = read(problems);
  if (until?.account === account && said[suite] === until.message) {
    const { [suite]: _over, ...others } = said;
    write(problems, others);
  }
};

/** Each answer of the MCP accounts' list, never the one kept while a newer is on its way. */
const mcpConnected = consoleRuntime.atom((get) => {
  const list = get(mcpAccountRows);
  return Effect.sync(() => {
    if (!AsyncResult.isSuccess(list) || list.waiting) {
      return;
    }
    const reach = reachOf(get);
    for (const { accounts, service } of list.value.services) {
      for (const { label, state } of accounts) {
        if (state === "connected") {
          nowConnected(reach, service, label);
        }
      }
    }
  });
});

/** Each account asked about again, by `askedKey`: two at once each have their own answer. */
export const askedAgain = Atom.make<AskedAgains>({}).pipe(Atom.keepAlive);

/** Each answer of the lists: what a check said before goes once it is no longer so. */
const askedMeanwhile = consoleRuntime.atom((get) => {
  const lists = get(snapshot);
  return Effect.sync(() => {
    if (AsyncResult.isSuccess(lists) && !lists.waiting) {
      get.set(askedAgain, stillSo(get.once(askedAgain), lists.value.accounts));
    }
  });
});

/** Follows the lists only while something was asked: the page reads them itself. */
const askedFollowed = Atom.make((get) => {
  if (Object.keys(get(askedAgain)).length > 0) {
    get.mount(askedMeanwhile);
  }
});

/**
 * Connect's account events, each handed to the waits, for as long as the waits are shown. The
 * stream is folded here rather than held in an atom, which keeps only the last of a burst.
 */
const accountEvents = consoleRuntime.atom((get) =>
  events(accountChanged).pipe(
    Stream.runForEach((event) =>
      Effect.sync(() => {
        const wait = get
          .once(currentWaits)
          .waiting.find(
            (entry) =>
              entry.suite === event.service && entry.account === event.account
          );
        if (event.status === "connected") {
          nowConnected(reachOf(get), event.service, event.account);
          if (wait?.attempt !== undefined) {
            get.set(connectedMeanwhile, [
              ...get.once(connectedMeanwhile),
              wait.attempt,
            ]);
          }
        }
        if (
          event.status !== "removed" &&
          wait?.attempt !== undefined &&
          (wait.webReconnect || !get.once(unreadable(wait.attempt)))
        ) {
          get.refresh(followAttempt(wait.attempt));
          return;
        }
        const who = whoIn(get.once(snapshot), event.service, event.account);
        get.set(
          waitState,
          who === undefined
            ? { event, type: "event" }
            : { event, type: "event", who }
        );
      })
    )
  )
);

const currentWaits = Atom.make(noWaits);

/**
 * Sign-ins started here and not yet finished. Set it with a WaitAction (waiting.ts); connect's
 * account events end the waits they finish, and what they end is said out loud.
 */
export const waitState: Atom.Writable<WaitState, WaitAction> = Atom.writable(
  (get) => {
    get.mount(signInOutcomes);
    return get(currentWaits);
  },
  (ctx, change) => {
    const before = ctx.get(waitState);
    const after = waits(before, change);
    ctx.set(currentWaits, after);
    if (after.said !== null && after.said !== before.said) {
      ctx.set(
        announcement,
        nextAnnouncement(ctx.get(announcement), after.said.text)
      );
    }
  }
);

/** A website sign-in as it was clicked, with its account's name once connect gave it one. */
export interface WebsiteTry {
  readonly account?: string;
  readonly click: Action;
}

/**
 * The last website sign-in of each suite, until something else is done with it: what its row says
 * went wrong is about this one only while it stands here.
 */
export const websiteTries = Atom.make<Readonly<Record<string, WebsiteTry>>>(
  {}
).pipe(Atom.keepAlive);

/** Why the last sign-in of a suite could not open, by suite. */
export const problems = Atom.make<Readonly<Record<string, BothWays>>>({}).pipe(
  Atom.keepAlive
);

/** The sign-ins opening a tab or a panel now, each by the wait its click began. */
const opening = Atom.make<readonly Waiting[]>([]).pipe(Atom.keepAlive);

/**
 * Suites whose sign-in is opening now: a second click on one does nothing. It opens for as long as
 * its row waits for the page or the code, so once the person stops waiting they can start again.
 */
export const openingNow = Atom.make((get) => {
  const opens = get(opening);
  return get(currentWaits)
    .waiting.filter(
      (each) =>
        opens.includes(each) ||
        (each.byCode === true && each.code === undefined)
    )
    .map((each) => each.suite);
});

/**
 * Whether the person gave this sign-in up, or began a newer one, which may have finished by now:
 * nothing opens for it, and what comes of it is not said. Its wait changes only once it is answered.
 */
const isGivenUp = (registry: AtomRegistry, entry: Waiting): boolean =>
  !registry.get(waitState).waiting.includes(entry);

/** Asks connect for a sign-in's page. Once it is given up, nothing opens for it. */
const askingFor =
  (
    registry: AtomRegistry,
    engine: Context.Context<IIIWorker>,
    entry: Waiting
  ) =>
  async <A, E extends Failure>(
    asked: Effect.Effect<A, E, IIIWorker>
  ): Promise<A> => {
    const answer = await Effect.runPromiseWith(engine)(
      inWords(asked, entry.name)
    );
    if (isGivenUp(registry, entry)) {
      throw new SaidHere({ message: GENERIC });
    }
    return answer;
  };

/** The starts the person cancelled before connect said which sign-in they opened. */
const cancelledStarts = new WeakSet<Waiting>();

/**
 * Suites whose last sign-in in iii's browser was refused or ran out: the row then offers the same
 * sign-in in a new tab instead, beside the reason in `problems`. Cleared by the suite's next click.
 */
export const hereFallback = Atom.make<Readonly<Record<string, true>>>({}).pipe(
  Atom.keepAlive
);

// Provider discovery can run while preparing the confirmation.
const SIGN_IN_TIMEOUT = "20 seconds";
// Longer than connect waits for web-sessions (30 seconds): given up before that, a tab could still
// open that this page knows nothing of, and a Cancel pressed meanwhile would end nothing.
const WEB_SIGN_IN_TIMEOUT = "45 seconds";
// Longer than connect's two calls to AWS may take (30 seconds each, identity-center.ts), so its own
// reason reaches the row.
const CODE_TIMEOUT = "70 seconds";

/**
 * A click that signs in: the suite, what the click does, this tab's window (the tab the click
 * opened; none for a web account's sign-in) and the console's panels, which a web account's
 * sign-in opens iii's Browser app in.
 */
export interface SignInStart {
  readonly suite: SuiteRow;
  readonly action: Action;
  readonly browser?: Opener;
  readonly confirm?: ConfirmProvider;
  /** For a sign-in by code: this console's address, where a tab the provider sends back goes. */
  readonly console?: string;
  readonly panels?: Panels;
  /**
   * The person's choice for a sign-in that can open in iii's browser (canSignInHere): there, in
   * their own profile or a private tab. Left out, or where it cannot open there, it opens in a tab
   * of the person's own browser as before.
   */
  readonly inBrowser?: { readonly private: boolean };
}

const NO_TAB =
  "The browser did not open a new tab. Allow this console to open tabs and try again.";

/** A click's sign-in did not start: nothing waits any more, and the row says why. */
const notStarted = (
  registry: AtomRegistry,
  entry: Waiting,
  message: string
) => {
  if (isGivenUp(registry, entry)) {
    return;
  }
  const { suite } = entry;
  registry.set(waitState, { suite, type: "stop" });
  registry.set(problems, { ...registry.get(problems), [suite]: message });
};

/**
 * A web account's sign-in: connect::accounts::web-sign-in keeps the account waiting and answers
 * the Browser app's tab, which opens in a panel beside this page; the row then waits for Continue.
 * Only a final account change announces success. A start answer alone cannot do that.
 */
const signInInPanel = (
  suite: SuiteRow,
  input: WebSignInInput,
  panels: Panels | undefined,
  entry: Waiting
) =>
  Effect.gen(function* signInPanel() {
    const registry = yield* AtomRegistry;
    // openWebSignIn (sign-in-tab.ts) is promise-shaped, tested on its own; its call to connect
    // runs here, on this atom's engine.
    const engine = yield* Effect.context<IIIWorker>();
    const ask = askingFor(registry, engine, entry);
    const api: WebSignIns = {
      signIn: async (given) =>
        await ask(
          call(webSignInFn, given, { timeout: WEB_SIGN_IN_TIMEOUT }).pipe(
            // Another click may have replaced it by now: nothing is said where it is over already.
            Effect.tap(({ account, sign_in: open }) =>
              open !== undefined && cancelledStarts.has(entry)
                ? endOpen(suite, { account, open, service: input.service })
                : Effect.void
            ),
            Effect.provideService(AtomRegistry, registry)
          )
        ),
    };
    yield* Effect.tryPromise({
      // connect's refusal comes in words already (inWords); anything else is the generic one.
      catch: (error) => (error instanceof SaidHere ? error.message : GENERIC),
      try: async () => await openWebSignIn(input, api, panels),
    }).pipe(
      Effect.match({
        onFailure: (message) => {
          notStarted(registry, entry, message);
        },
        onSuccess: ({ account, attempt, sign_in: open, state }) => {
          const tries = registry.get(websiteTries);
          const tried = tries[suite.id];
          if (tried !== undefined) {
            registry.set(websiteTries, {
              ...tries,
              [suite.id]: { ...tried, account },
            });
          }
          const said =
            state === "connected"
              ? `Check the connection status for ${suite.name}.`
              : `The ${suite.name} sign-in opened in the Browser panel. Sign in there. This page updates by itself once you're in.`;
          registry.set(
            waitState,
            state === "connected"
              ? { suite: suite.id, type: "stop" }
              : {
                  account,
                  attempt,
                  open,
                  service: input.service,
                  suite: suite.id,
                  type: "in-browser",
                }
          );
          registry.set(
            announcement,
            nextAnnouncement(registry.get(announcement), said)
          );
        },
      })
    );
    // The account it keeps waiting is new to the lists: they are read again.
    registry.refresh(snapshot);
  });

/** What a screen reader hears once the code is on the row: what to do with it, and where. */
const codeSaid: Record<
  (typeof codeSignIn.output.Type)["use"],
  (where: string, code: string) => string
> = {
  check: (where, code) =>
    `Approve the sign-in on ${where}'s page once it shows the code ${code}.`,
  enter: (where, code) => `Enter the code ${code} on ${where}'s page.`,
  if_asked: (where, code) =>
    `Allow the connection on ${where}'s page. If it asks for a code, it is ${code}.`,
};

/**
 * Starts a sign-in by code, whose code and provider's link the row then shows. An answer to a start
 * the person stopped waiting for changes and says nothing, even once a newer one waits.
 */
const signInByCode = (
  suite: SuiteRow,
  input: typeof codeSignIn.input.Type,
  wait: Waiting
) =>
  Effect.gen(function* signInCode() {
    const registry = yield* AtomRegistry;
    yield* inWords(
      call(codeSignIn, input, { timeout: CODE_TIMEOUT }),
      suite.name
    ).pipe(
      Effect.match({
        onFailure: ({ message }) => {
          if (registry.get(waitState).waiting.includes(wait)) {
            notStarted(registry, wait, message);
          }
        },
        onSuccess: ({ account, attempt, code, link, use }) => {
          if (!registry.get(waitState).waiting.includes(wait)) {
            return;
          }
          registry.set(waitState, {
            account,
            attempt,
            code: {
              asked: input,
              code,
              link,
              use,
              worked: suite.accounts.some(
                (row) => row.account === input.account && !row.needsPerson
              ),
            },
            type: "code",
            wait,
          });
          registry.set(
            announcement,
            // A code can look like a phone number, and has to be said.
            nextSaid(
              registry.get(announcement),
              codeSaid[use](suite.signInWith ?? suite.name, code)
            )
          );
        },
      })
    );
  });

/**
 * The tab of each suite's latest sign-in in iii's browser, by suite: what ties a sign-in's expiry
 * to its own attempt. Every click on a suite clears it, so an older attempt's expiry never ends a
 * later wait.
 */
const hereTabs = Atom.make<Readonly<Record<string, string>>>({}).pipe(
  Atom.keepAlive
);

/** How a sign-in in iii's browser ended without connecting, as connect says it. */
type Ending = typeof signInEnded.input.Type.outcome;

/**
 * Endings connect told of before this page knew their tab (a decline faster than the browser's
 * answer to the page), by tab, the last few: the attempt they end takes them up once its tab is
 * known. Only the newest EARLY_KEPT are kept: an ending of a tab this page never opened (another
 * page's) is pushed out by later ones.
 */
const endedEarly = Atom.make<Readonly<Record<string, Ending>>>({}).pipe(
  Atom.keepAlive
);

/** How many early endings are kept, the newest. */
const EARLY_KEPT = 20;

/** A suite's last sign-in for several services, and whether it ended as a refusal would. */
export interface Asked {
  readonly input: SignInInput;
  readonly refused: boolean;
}

/**
 * The last sign-in for several services of each suite, until another starts, it connects, or its
 * account is removed or given another choice: trying again starts from its ticks, and only one that ended as a provider's
 * refusal would is offered with less.
 */
export const askedLast = Atom.make<ReadonlyMap<string, Asked>>(new Map()).pipe(
  Atom.keepAlive
);

type AskedBySuite = Atom.Type<typeof askedLast>;

const withoutAsked = (before: AskedBySuite, suite: string): AskedBySuite =>
  new Map([...before].filter(([id]) => id !== suite));

const markRefused = (before: AskedBySuite, suite: string): AskedBySuite => {
  const had = before.get(suite);
  return had === undefined
    ? before
    : new Map(before).set(suite, { ...had, refused: true });
};

/** The endings that leave a provider's refusal possible: it may show its own page for one. */
const MAYBE_REFUSED = new Set([
  APP_LACKS_RIGHTS,
  "sign-in.expired",
  "sign-in.not-completed",
]);

/**
 * Whether a sign-in's account has any service on that it asked for. It asks only for services that
 * were off, so one that is on now came with it. A new account may be kept under another name than
 * the one it was asked for with: it is one that was not there at the click.
 */
const cameOn = (asked: SignInInput, { account, beside, suite }: Waiting) =>
  call(accountsForPage, {}, READ).pipe(
    Effect.map(({ accounts }) =>
      accounts.some(
        (each) =>
          (each.account === (asked.account ?? account) ||
            (each.service === suite &&
              beside?.includes(each.account) === false)) &&
          // A renewal's services were on already: only its status tells.
          (asked.again !== true || each.status === "connected") &&
          asked.services?.some((id) => each.services?.includes(id)) === true
      )
    )
  );

/**
 * Whether a sign-in brought its account: one is there that was not at the click, or the one that
 * needed it then works now.
 */
const broughtOne = ({ account: own, beside, needed, suite }: Waiting) =>
  call(accountsForPage, {}, READ).pipe(
    Effect.map(({ accounts }) =>
      accounts.some(
        ({ account, service, status }) =>
          service === suite &&
          (beside?.includes(account) === false ||
            (needed === true && account === own && status === "connected"))
      )
    )
  );

/** What a sign-in by code asked for, to tell whether it connected. */
const codeAsked = ({ code }: Waiting): SignInInput | undefined =>
  code === undefined
    ? undefined
    : { ...code.asked, services: [code.asked.service] };

/** Whether an MCP sign-in started here connected its account, found by its entry's full name. */
const mcpFinished = ({ mcp }: Waiting) =>
  call(mcpAccountsList, {}, READ).pipe(
    Effect.map(({ services }) =>
      services.some(({ accounts }) =>
        accounts.some((account) => finishedSignIn(mcp, account))
      )
    )
  );

/** What the row calls the account an MCP sign-in was for, once the list has answered. */
const mcpTitle = (
  { name, suite }: Waiting,
  account: string | undefined,
  rows: typeof mcpAccountsList.output.Type | undefined,
  onStream: boolean
) =>
  account === undefined
    ? name
    : mcpAloud(
        name,
        rows?.services.find(({ service }) => service === suite)?.accounts ?? [],
        account,
        onStream
      );

/** How ending a suite's attempt in iii's browser reads and writes atoms: a registry, or an atom's get. */
interface Reach {
  readonly read: <A>(atom: Atom.Atom<A>) => A;
  readonly write: <R, W>(atom: Atom.Writable<R, W>, value: W) => void;
}

/** That of an atom which reads without following what it reads. */
const reachOf = (get: Atom.AtomContext): Reach => ({
  read: (atom) => get.once(atom),
  write: (atom, value) => {
    get.set(atom, value);
  },
});

/**
 * A suite's attempt in iii's browser ended without connecting: its wait ends, the row says how in
 * the page's words, and offers the same sign-in in a new tab.
 */
const endHere = (
  { read, write }: Reach,
  suite: string,
  name: string,
  how: Ending,
  /** The provider sent it back unfinished, as it does when it refuses what was asked for. */
  refused: boolean
) => {
  const { [suite]: _ended, ...otherTabs } = read(hereTabs);
  write(hereTabs, otherTabs);
  write(waitState, { suite, type: "stop" });
  write(problems, { ...read(problems), [suite]: signInEndedWords(name, how) });
  write(hereFallback, { ...read(hereFallback), [suite]: true });
  if (refused) {
    write(askedLast, markRefused(read(askedLast), suite));
  }
};

/**
 * Connect's word that a sign-in started in iii's browser ended without connecting (declined, or
 * not completed). It ends the wait of the attempt it names (its tab) and no other: a late ending of
 * an earlier attempt leaves a newer one waiting. One that comes before this page knows its tab is
 * kept for it (endedEarly).
 */
const signInEndings = consoleRuntime.atom((get) =>
  events(signInEnded).pipe(
    Stream.runForEach((ended) =>
      Effect.sync(() => {
        // The private attempt read says why, and names a refused callback. Keep following it.
        if (
          ended.redirect_mismatch === true ||
          ended.app_lacks_rights === true
        ) {
          return;
        }
        const suite = ended.service;
        if (get.once(hereTabs)[suite] === ended.tab) {
          const wait = get
            .once(waitState)
            .waiting.find((each) => each.suite === suite);
          // The person stopped waiting for it: the attempt is forgotten, and the row left alone.
          if (wait === undefined) {
            const { [suite]: _stopped, ...otherTabs } = get.once(hereTabs);
            get.set(hereTabs, otherTabs);
            return;
          }
          endHere(
            reachOf(get),
            suite,
            wait.name,
            ended.outcome,
            ended.not_completed === true
          );
          return;
        }
        const kept = Object.entries(get.once(endedEarly)).slice(
          -(EARLY_KEPT - 1)
        );
        get.set(endedEarly, {
          ...Object.fromEntries(kept),
          [ended.tab]: ended.outcome,
        });
      })
    )
  )
);

/**
 * Connect no longer knows a sign-in for several services, or one by code: it ran out, or finished
 * long enough ago.
 * The account says which. Once another took its place, nothing is said here.
 */
const forgotten = ({ read, write }: Reach, wait: Waiting) =>
  Effect.gen(function* told() {
    const { suite, name } = wait;
    const say = (message: string) => {
      write(problems, { ...read(problems), [suite]: message });
      write(announcement, nextAnnouncement(read(announcement), message));
    };
    if (wait.mcp !== undefined) {
      const finished = yield* mcpFinished(wait).pipe(
        // Swallowed on purpose: a list that does not answer cannot say that it finished.
        Effect.orElseSucceed(() => false)
      );
      if (!finished && read(currentWaits).waiting.includes(wait)) {
        say(signInOver(name));
      }
      return true;
    }
    const asked = read(askedLast).get(suite)?.input ?? codeAsked(wait);
    if (asked === undefined) {
      const brought = yield* broughtOne(wait).pipe(
        // Swallowed on purpose: a list that does not answer cannot say that it finished.
        Effect.orElseSucceed(() => false)
      );
      if (!brought && read(currentWaits).waiting.includes(wait)) {
        say(signInOver(name));
      }
      return false;
    }
    const connected = yield* cameOn(asked, wait).pipe(Effect.option);
    if (!read(currentWaits).waiting.includes(wait)) {
      return false;
    }
    if (Option.isNone(connected)) {
      say(signInUnread(name));
      return false;
    }
    if (connected.value) {
      write(askedLast, withoutAsked(read(askedLast), suite));
      // The account worked before this renewal too, so nothing tells whether it was approved.
      if (wait.code?.worked === true) {
        say(signInLost(name));
      }
      return true;
    }
    // A provider that refuses on its own page sends nobody back: it only runs out.
    write(askedLast, markRefused(read(askedLast), suite));
    say(attemptWords("sign-in.expired", name));
    if (read(hereTabs)[suite] !== undefined) {
      write(hereFallback, { ...read(hereFallback), [suite]: true });
    }
    return true;
  });

/** That an account is connected, by who it is when the page knows. */
const connectedNow = (
  read: AsyncResult.AsyncResult<Snapshot, unknown>,
  { name, suite }: Waiting,
  account: string
): BothWays => {
  const who = whoIn(read, suite, account) ?? "";
  return saying(
    who,
    (called) =>
      `${called === "" ? name : ofService(name, called)} is connected.`
  );
};

/** What the page keeps, reads again and says once a sign-in connected its account. */
const connectedBy = (get: Atom.AtomContext, wait: Waiting, said: BothWays) => {
  get.set(askedLast, withoutAsked(get.once(askedLast), wait.suite));
  if (wait.registration !== undefined) {
    rememberConfirmation(wait.registration);
  }
  get.refresh(snapshot);
  get.set(announcement, nextAnnouncement(get.once(announcement), said));
};

/**
 * A try the person started over, whose tab may still be open: connected there, the account is
 * connected, and the newer try waits for nothing any more. That it failed says nothing of that one.
 */
const followEarlier = Atom.family((attempt: string) =>
  consoleRuntime
    .atom((get) =>
      Effect.gen(function* follow() {
        const answer = yield* untilEnded(attempt);
        const wait = get
          .once(currentWaits)
          .waiting.find(({ earlier }) => earlier?.includes(attempt) === true);
        if (answer.state !== "done" || wait === undefined) {
          return;
        }
        connectedBy(
          get,
          wait,
          connectedNow(get.once(snapshot), wait, answer.account)
        );
        get.set(waitState, { suite: wait.suite, type: "done" });
      })
    )
    .pipe(Atom.setIdleTTL(0))
);

// One read at a time for this exact wait. Changing the list keeps other rows' polls
// alive. A late answer after Stop or Try again has no row to update.
const followAttempt = Atom.family((attempt: string) =>
  consoleRuntime
    .atom((get) =>
      Effect.gen(function* follow() {
        const wait = get
          .once(currentWaits)
          .waiting.find((entry) => entry.attempt === attempt);
        if (wait === undefined) {
          return;
        }
        const { suite, name } = wait;
        const fallback = unreadable(attempt);
        get.mount(fallback);
        const answer = yield* untilEnded(attempt, (available) => {
          get.set(fallback, !available);
          if (available) {
            // Still waiting after its account connected: that was not what ended it.
            const connected = get.once(connectedMeanwhile);
            if (connected.includes(attempt)) {
              get.set(
                connectedMeanwhile,
                connected.filter((each) => each !== attempt)
              );
            }
          }
        });
        const mcpRows =
          wait.mcp === undefined
            ? undefined
            : Option.getOrUndefined(
                yield* get.resultOnce(mcpAccountRows).pipe(Effect.option)
              );
        // The same attempt, not the same entry: Continue marks the entry as being checked.
        const current = get
          .once(currentWaits)
          .waiting.find((entry) => entry.attempt === attempt);
        if (current === undefined) {
          return;
        }
        // Its accounts are mcp-client's, which no account event of connect's announces. Asked before
        // anything is said, so what is said is not held against the list from before.
        if (wait.mcp !== undefined) {
          get.refresh(mcpAccountRows);
        }
        if (answer.state === "gone" && answer.cancelled === true) {
          // The person ended it, in another window: its row is as it was before, and says no more.
          get.refresh(snapshot);
          get.set(waitState, { type: "stop", suite });
          return;
        }
        if (answer.state === "gone") {
          yield* forgotten(reachOf(get), current);
          // That asked for the accounts itself: the row shows what it found, not the read before it.
          if (wait.mcp !== undefined) {
            get.refresh(mcpAccountRows);
          }
          get.refresh(snapshot);
          // Another sign-in may have started while the account was read: its wait is not this one's.
          if (
            !get
              .once(currentWaits)
              .waiting.some((entry) => entry.attempt === attempt)
          ) {
            return;
          }
        }
        if (answer.state === "failed") {
          if (MAYBE_REFUSED.has(answer.reason.key)) {
            get.set(askedLast, markRefused(get.once(askedLast), suite));
          }
          if (current.inBrowser !== undefined) {
            get.set(waitState, { type: "continued", wait: current });
          }
          const { key } = answer.reason;
          if (
            UNTIL_CONNECTED.has(key) &&
            get.once(connectedMeanwhile).includes(attempt)
          ) {
            // The account connected before this was read: there is nothing left to say of it.
            get.set(waitState, { type: "stop", suite });
            return;
          }
          const message = bothWays((onStream) =>
            failedWords(answer, name, (why, account) => {
              if (current.mcp !== undefined) {
                const title = mcpTitle(current, account, mcpRows, onStream);
                return endedWords(why, name, title);
              }
              const which = whichIn(
                get.once(snapshot),
                suite,
                account ?? current.account
              );
              return attemptWords(
                why,
                name,
                which === undefined ? undefined : readAs(which, onStream)
              );
            })
          );
          get.set(problems, { ...get.once(problems), [suite]: message });
          get.set(
            untilConnected,
            saidUntilConnected(get.once(untilConnected), suite, key, {
              account: answer.account ?? current.account,
              message,
            })
          );
          if (get.once(hereTabs)[suite] !== undefined) {
            get.set(hereFallback, { ...get.once(hereFallback), [suite]: true });
          }
          get.set(
            announcement,
            nextAnnouncement(get.once(announcement), message)
          );
        }
        if (answer.state === "done") {
          connectedBy(
            get,
            wait,
            wait.mcp === undefined
              ? connectedNow(get.once(snapshot), wait, answer.account)
              : bothWays((onStream) =>
                  connectedWords(
                    name,
                    mcpTitle(wait, answer.account, mcpRows, onStream)
                  )
                )
          );
        }
        get.set(waitState, {
          type: answer.state === "done" ? "done" : "stop",
          suite,
        });
      })
    )
    .pipe(Atom.setIdleTTL(0))
);

/**
 * Connect's word that a sign-in's tab came back. The page asks how its waits stand now, not at
 * their next turn: the row is settled when the person is back on it, and connect, seeing this page
 * still open, lets that tab close (src/way-back.ts). The attempt may be known here by its link's id.
 */
const askAttempts = (get: Atom.AtomContext) =>
  Effect.sync(() => {
    for (const { attempt, earlier } of get.once(currentWaits).waiting) {
      if (attempt !== undefined) {
        get.refresh(followAttempt(attempt));
      }
      for (const each of earlier ?? []) {
        get.refresh(followEarlier(each));
      }
    }
  });

const attemptEndings = consoleRuntime.atom((get) =>
  events(attemptEnded).pipe(Stream.runForEach(() => askAttempts(get)))
);

/**
 * The person is back from the provider's page, or the tab's connection is. A question asked while
 * it was down is never answered, so each wait asks again now rather than when that one gives up.
 */
const attemptsOnReturn = consoleRuntime.atom((get) =>
  Stream.merge(changes([]), reconnects).pipe(
    Stream.runForEach(() => askAttempts(get))
  )
);

// Sources that settle a waiting row. Mounting keeps each event stream alive without
// resetting the waits whenever an event arrives.
const signInOutcomes = Atom.make((get) => {
  get.mount(accountEvents);
  get.mount(askedFollowed);
  get.mount(signInEndings);
  get.mount(attemptEndings);
  get.mount(attemptsOnReturn);
  // From the first time a row said that: the list is the one the page shows.
  if (Object.keys(get(untilConnected)).length > 0) {
    get.mount(mcpConnected);
  }
  for (const wait of get(currentWaits).waiting) {
    if (wait.attempt !== undefined) {
      get.mount(followAttempt(wait.attempt));
    }
    for (const attempt of wait.earlier ?? []) {
      get.mount(followEarlier(attempt));
    }
  }
});

const decodeAsked = Schema.decodeUnknownOption(
  Schema.fromJsonString(signInTab.input)
);

/**
 * Where the sign-in a checklist amounts to would go, by the input as JSON: what connect answers
 * before anything is confirmed. Nothing for no input, while it is asked, or when connect refuses;
 * the button then asks again and says why.
 */
export const signInReview = Atom.family((asked: string) => {
  const input = Option.getOrUndefined(decodeAsked(asked));
  const none: ProviderReview | undefined = undefined;
  if (input === undefined) {
    return Atom.make(none);
  }
  // Asked once the choice rests: one tick or letter more takes this one's place.
  const answer = Effect.sleep("300 millis").pipe(
    Effect.andThen(call(signInTab, input, { timeout: SIGN_IN_TIMEOUT })),
    Effect.map((given) => ("confirm" in given ? given : none)),
    Effect.orElseSucceed(() => none)
  );
  return consoleRuntime
    .atom((get) => {
      // An app, or the address people come back to, may have changed with the lists.
      get(snapshot);
      return answer;
    })
    .pipe(
      Atom.map((read) => (AsyncResult.isSuccess(read) ? read.value : none)),
      Atom.setIdleTTL(0)
    );
});

/**
 * Suites whose sign-in iii's browser refused on this page, with why: their readiness says so, and
 * their sign-in opens in a new tab, until the page is opened again.
 */
const hereRefused = Atom.make<Readonly<Record<string, string>>>({}).pipe(
  Atom.keepAlive
);

/** A sign-in opened in iii's browser: for whom, in which tab, and until when (epoch ms). */
interface HereOpened {
  readonly account: string;
  readonly tab: string;
  readonly until: number;
}

/**
 * A sign-in in iii's browser: connect::accounts::sign-in-here starts it and answers the browser's
 * tab, which opens in a panel beside this page; the row waits for the account's event as for any
 * sign-in. A sign-in that runs out first ends the wait and says so. One that cannot open there
 * says why, for the person to open it in a new tab instead.
 */
const signInHerePanel = (
  suite: SuiteRow,
  input: SignInHereInput,
  clicked: Action,
  panels: Panels | undefined,
  provider: ProviderCheck | undefined,
  entry: Waiting
) =>
  Effect.gen(function* signInHere() {
    const registry = yield* AtomRegistry;
    // openSignInHere (sign-in-tab.ts) is promise-shaped, tested on its own; its call to connect
    // runs here, on this atom's engine.
    const engine = yield* Effect.context<IIIWorker>();
    const ask = askingFor(registry, engine, entry);
    const api: HereSignIns = {
      signIn: async (given) =>
        await ask(call(signInHereFn, given, { timeout: SIGN_IN_TIMEOUT })),
    };
    const answer = yield* Effect.tryPromise({
      catch: (error) => (error instanceof SaidHere ? error.message : GENERIC),
      try: async () => {
        if (provider === undefined) {
          if (suite.providerTab === true) {
            throw new SaidHere({ message: GENERIC });
          }
          return await openSignInHere(input, api, panels);
        }
        const review = await reviewProvider(clicked, provider);
        return review === undefined
          ? undefined
          : await openSignInHere(
              { ...input, confirm: review.confirm },
              api,
              panels
            );
      },
    }).pipe(Effect.result);
    if (isGivenUp(registry, entry)) {
      return Option.none<HereOpened>();
    }
    const refused = (message: string) => {
      notStarted(registry, entry, message);
      // Until the page is read again, this suite's sign-in opens in a new tab, and says why: a
      // button that only refuses is never left on the row. The others are asked again.
      registry.set(hereRefused, {
        ...registry.get(hereRefused),
        [suite.id]: message,
      });
      registry.set(hereFallback, {
        ...registry.get(hereFallback),
        [suite.id]: true,
      });
    };
    if (answer._tag === "Failure") {
      refused(answer.failure);
      return Option.none<HereOpened>();
    }
    if (answer.success === undefined) {
      // They said no to where it goes. Without a word of it, the dialog would take how the account
      // stood before for what came of this.
      notStarted(registry, entry, NOT_FINISHED);
      return Option.none<HereOpened>();
    }
    if (answer.success.outcome === "elsewhere") {
      refused(notHereWords(answer.success.why) ?? GENERIC);
      return Option.none<HereOpened>();
    }
    clicked.onClientUsed?.();
    const { account, attempt, expires_at: expiresAt, tab } = answer.success;
    registry.set(hereTabs, { ...registry.get(hereTabs), [suite.id]: tab });
    registry.set(waitState, {
      account,
      attempt,
      registration: provider?.pending,
      suite: suite.id,
      type: "name",
    });
    // Connect may have said it ended before this answer came: that ending is this attempt's.
    const { [tab]: early, ...stillEarly } = registry.get(endedEarly);
    if (early !== undefined) {
      registry.set(endedEarly, stillEarly);
      // The person stopped waiting while it opened: the attempt is forgotten, the row left alone.
      if (
        !registry.get(waitState).waiting.some((each) => each.suite === suite.id)
      ) {
        const { [suite.id]: _stopped, ...otherTabs } = registry.get(hereTabs);
        registry.set(hereTabs, otherTabs);
        return Option.none<HereOpened>();
      }
      endHere(
        {
          read: (atom) => registry.get(atom),
          write: (atom, value) => {
            registry.set(atom, value);
          },
        },
        suite.id,
        suite.name,
        early,
        false
      );
      return Option.none<HereOpened>();
    }
    registry.set(
      announcement,
      nextAnnouncement(
        registry.get(announcement),
        `The ${suite.name} sign-in opened in the Browser panel. Sign in there; this row updates when you are done.`
      )
    );
    return Option.some({ account, tab, until: Date.parse(expiresAt) });
  });

/**
 * After a sign-in in iii's browser runs out: when its wait is still open (no event ended it),
 * connect has forgotten the sign-in and the browser closed its tab, so the row says it expired.
 */
const expireAfter = (
  suite: SuiteRow,
  account: string,
  until: number,
  tab: string
) =>
  Effect.gen(function* expire() {
    const registry = yield* AtomRegistry;
    yield* Effect.sleep(Math.max(0, until - Date.now()));
    // Only this attempt's: a later click on the suite, of any kind, has taken its place.
    const ours = registry.get(hereTabs)[suite.id] === tab;
    const wait = registry
      .get(waitState)
      .waiting.find(
        (each) => each.suite === suite.id && each.account === account
      );
    if (!ours || wait === undefined) {
      return;
    }
    // It may have finished while this page slept: then the account has what it asked for.
    if (registry.get(askedLast).has(suite.id)) {
      const told = yield* forgotten(
        {
          read: (atom) => registry.get(atom),
          write: (atom, value) => {
            registry.set(atom, value);
          },
        },
        wait
      );
      if (!registry.get(waitState).waiting.includes(wait)) {
        return;
      }
      registry.refresh(snapshot);
      if (told) {
        registry.set(waitState, { suite: suite.id, type: "stop" });
        return;
      }
    }
    // Its time is up, whether or not the account could be read.
    registry.set(askedLast, markRefused(registry.get(askedLast), suite.id));
    registry.set(waitState, { suite: suite.id, type: "stop" });
    registry.set(problems, {
      ...registry.get(problems),
      [suite.id]: signInExpired(suite.name),
    });
    registry.set(hereFallback, {
      ...registry.get(hereFallback),
      [suite.id]: true,
    });
  });

/** A click with the consent it needs, asked for now; none without one, and then nothing starts. */
const withConsent = ({ consent, ...asked }: Action) =>
  consent === undefined
    ? Effect.succeed<Action | undefined>(asked)
    : Effect.promise(consent).pipe(
        Effect.map((replace): Action | undefined =>
          replace === undefined ? undefined : { ...asked, replace }
        )
      );

/** The click with its consent, while its sign-in still waits; none where it ended meanwhile. */
const stillClicked = Effect.fnUntraced(function* stillClicked(
  registry: AtomRegistry,
  entry: Waiting,
  click: Action
) {
  const clicked = yield* withConsent(click);
  // Another sign-in of the suite may wait by now, or none: that is not this one's to end.
  if (!registry.get(waitState).waiting.includes(entry)) {
    return;
  }
  if (clicked === undefined) {
    // Why connect gave none is said already.
    registry.set(waitState, { suite: entry.suite, type: "stop" });
  }
  return clicked;
});

/** Whether the account a click is for needs a sign-in, for what is said if connect forgets it. */
const neededBy = (
  { accounts }: SuiteRow,
  own: string | undefined
): Pick<Waiting, "needed"> =>
  accounts.some(({ account, needsPerson }) => account === own && needsPerson)
    ? { needed: true }
    : {};

/** Keeps a website's click for whoever brings the sign-in of their own browser in its place. */
const noteTry = (registry: AtomRegistry, suite: SuiteRow, click: Action) => {
  if (webSignInOf(suite, click) !== undefined) {
    registry.set(websiteTries, {
      ...registry.get(websiteTries),
      [suite.id]: { ...accountOf(click), click },
    });
  }
};

/** What a click's sign-in asked for, kept beside the page's lists until the next click. */
const askedNow = (
  before: ReadonlyMap<string, Asked>,
  suite: string,
  click: Action
): ReadonlyMap<string, Asked> => {
  const several = askedSeveral(click);
  const others = withoutAsked(before, suite);
  return several === undefined
    ? others
    : new Map(others).set(suite, { input: several, refused: false });
};

/**
 * Opens a sign-in in a tab of its own: waiting from the click on (so an event that comes before
 * the tab is on its way counts), connect::accounts::sign-in called through its contract when the
 * click needs a link, and why it could not open kept for the suite. A second click on a suite
 * while its sign-in opens does nothing; one while it still waits for its consent, or after the
 * person stopped waiting, takes its place. Sign-ins of different suites run side by side.
 */
export const startSignIn = consoleRuntime.fn<SignInStart>()(
  ({ action: click, browser, confirm, console, inBrowser, panels, suite }) =>
    Effect.gen(function* signInClick() {
      const registry = yield* AtomRegistry;
      if (
        suite.cannotStart !== undefined ||
        registry.get(openingNow).includes(suite.id)
      ) {
        return;
      }
      registry.set(
        askedLast,
        askedNow(registry.get(askedLast), suite.id, click)
      );
      // A new click replaces whatever sign-in of the suite was waiting in iii's browser.
      const { [suite.id]: _earlier, ...otherTabs } = registry.get(hereTabs);
      registry.set(hereTabs, otherTabs);
      const { [suite.id]: _fellBack, ...stillFallen } =
        registry.get(hereFallback);
      registry.set(hereFallback, stillFallen);
      const { [suite.id]: had, ...rest } = registry.get(problems);
      if (had !== undefined) {
        registry.set(problems, rest);
      }
      const entry: Mutable<Waiting> = {
        beside: suite.accounts.map(({ account }) => account),
        name: suite.name,
        suite: suite.id,
        ...accountOf(click),
        ...neededBy(suite, accountOf(click).account),
      };
      Object.assign(entry, triedBefore(registry.get(waitState).waiting, entry));
      const web = webSignInOf(suite, click);
      if (web?.again === true) {
        entry.webReconnect = true;
      }
      noteTry(registry, suite, click);
      if (browser !== undefined && suite.takes !== "web") {
        entry.retry = { kind: click.kind, input: click.input };
      }
      if (suite.byCode === true) {
        entry.byCode = true;
      }
      registry.set(waitState, { entry, type: "start" });
      const clicked = yield* stillClicked(registry, entry, click);
      if (clicked === undefined) {
        return;
      }
      if (suite.byCode === true) {
        yield* signInByCode(
          suite,
          console === undefined ? clicked.input : { ...clicked.input, console },
          entry
        );
        return;
      }
      registry.set(opening, [...registry.get(opening), entry]);
      const done = Effect.sync(() => {
        registry.set(
          opening,
          registry.get(opening).filter((each) => each !== entry)
        );
      });
      if (web !== undefined) {
        yield* signInInPanel(suite, web, panels, entry).pipe(
          Effect.ensuring(done)
        );
        return;
      }
      // Where it opens is the page's choice, made in the click from canSignInHere: a tab of the
      // person's own when it opened one (`browser`), else iii's browser when asked (`inBrowser`).
      // Read again here, an answer that changed since could leave the page's tab open for nothing,
      // or a click with no tab to open. connect checks again, and a refusal falls back on the row.
      const here =
        browser === undefined
          ? signInHereOf(
              clicked,
              inBrowser !== undefined,
              inBrowser?.private === true
            )
          : undefined;
      const engine = yield* Effect.context<IIIWorker>();
      const ask = askingFor(registry, engine, entry);
      const signedInAgain = rowOf(suite, clicked.input.account);
      const provider: ProviderCheck | undefined =
        suite.providerTab === true && confirm !== undefined
          ? {
              confirm,
              suite: suite.id,
              who:
                signedInAgain &&
                ((onStream) =>
                  inQuestion(
                    calledIn({ ...suite, live: onStream }, signedInAgain),
                    onStream
                  )),
              ask: async (input) =>
                await ask(call(signInTab, input, { timeout: SIGN_IN_TIMEOUT })),
            }
          : undefined;
      if (here !== undefined) {
        const opened = yield* signInHerePanel(
          suite,
          here,
          clicked,
          panels,
          provider,
          entry
        ).pipe(Effect.ensuring(done));
        if (Option.isSome(opened)) {
          // Waits on its own, so the click is done once the tab opened.
          yield* expireAfter(
            suite,
            opened.value.account,
            opened.value.until,
            opened.value.tab
          ).pipe(Effect.forkDetach);
        }
        return;
      }
      // The tab opens in the confirmation click for a registered app, or the original
      // click for an external link. Neither flow keeps the authorization URL in an atom.
      const links: SignInLinks = {
        signIn: async (input) =>
          await ask(call(signIn, input, { timeout: SIGN_IN_TIMEOUT })),
      };
      yield* Effect.tryPromise({
        // connect's refusal comes in the page's words already (inWords), and the flow's own
        // refusals are its fixed sentences (sign-in-tab.ts): both are SaidHere. Anything else the
        // browser threw is the generic sentence, never its text.
        catch: (error) => (error instanceof SaidHere ? error.message : GENERIC),
        try: async () => {
          if (browser === undefined) {
            throw new SaidHere({ message: NO_TAB });
          }
          if (suite.providerTab === true) {
            if (provider === undefined) {
              throw new SaidHere({ message: GENERIC });
            }
            return await openProvider(clicked, browser, provider);
          }
          return await openSignIn(clicked, links, browser);
        },
      }).pipe(
        Effect.match({
          onFailure: (message) => {
            notStarted(registry, entry, message);
          },
          onSuccess: (started) => {
            if (started === undefined) {
              // They said no to where it goes. Without a word of it, the dialog would take how the account
              // stood before for what came of this.
              notStarted(registry, entry, NOT_FINISHED);
              return;
            }
            clicked.onClientUsed?.();
            const { account, attempt } = started;
            registry.set(waitState, {
              account,
              attempt,
              registration: provider?.pending,
              suite: suite.id,
              type: "name",
            });
            registry.set(
              announcement,
              nextAnnouncement(
                registry.get(announcement),
                `The ${suite.name} sign-in opened in a new tab.`
              )
            );
          },
        }),
        Effect.ensuring(done)
      );
    }).pipe(
      // A tab opened ahead of the click's questions goes when none of them came to use it.
      Effect.ensuring(
        Effect.sync(() => {
          browser?.release?.();
        })
      )
    ),
  { concurrent: true }
);

/**
 * Whether a sign-in begun here still goes on: the page then knows of it when it is opened again. Its
 * start goes on too, where the copy of the page it was pressed in closes for it (ConsolePage's
 * `together`).
 */
export const signInsUnderWay = Atom.make((get) => {
  get.mount(startSignIn);
  get.mount(writeServer);
  const goesOn = get(currentWaits).waiting.length > 0;
  // Only then is anything listened for: a page that is closed otherwise asks for nothing more.
  if (goesOn) {
    get.mount(waitState);
  }
  return (
    goesOn ||
    [...get(serverChanges).values()].some((change) => change.busy !== undefined)
  );
});

/**
 * What the rows' readiness is asked about, as one text: the sign-ins the lists offer, what of each
 * service decides whether one can start, and where each account stands, which decides what a website
 * can be linked to. A list read again that says the same is the same text, and asks nobody anything
 * again.
 */
const Rows = Schema.fromJsonString(
  Schema.Struct({
    accounts: Schema.Array(Schema.Array(Schema.String)),
    here: Schema.Array(Schema.Array(Schema.String)),
    web: Schema.Array(Schema.Array(Schema.String)),
  })
);
const encodeRows = Schema.encodeSync(Rows);
const decodeRows = Schema.decodeSync(Rows);

/**
 * What a service's readiness turns on beside iii's browser and web-sessions, as far as the lists
 * tell it: whether it can be connected yet, and whether it signs in by a code. A service registered
 * again can change both. They say nothing of `auth.checks_pkce`.
 */
const termsOf = ({ byCode, notYet }: SuiteRow): string =>
  JSON.stringify([notYet === undefined, byCode === true]);

/** The lists were not read: the rows shown are old, and confirm nothing. */
const FAILED = "";

const rowsAsked = Atom.make((get): string | undefined => {
  const { data, error } = get(shown);
  if (error !== null) {
    return FAILED;
  }
  // Asked once, about this visit's rows: never first about those of the last one.
  if (data === null || get(listsAreOld)) {
    return;
  }
  const { accounts, clients, services } = data;
  const here: string[][] = [];
  const web: string[][] = [];
  for (const suite of signInsOf(services, accounts, clients)) {
    const site = webServiceOf(suite);
    if (site !== undefined) {
      web.push([site, suite.id, suite.name, termsOf(suite)]);
    }
    const page = signInServiceOf(suite);
    if (page !== undefined) {
      here.push([page, suite.id, termsOf(suite)]);
    }
  }
  return encodeRows({
    accounts: accounts.map((row) => [row.service, row.account, row.status]),
    here,
    web,
  });
});

/** The readiness of the rows, and whether every row's was answered. */
interface Answered<A> {
  readonly all: boolean;
  readonly rows: A;
}

/**
 * A read of readiness for the rows the lists show now; none without lists that were just read. A
 * call that fails stays a failure, and one that a row's answer is missing from is shown: both are
 * made again. What stops a sign-in can end with no word of it, so any check asks again too.
 */
const forRows = <A extends ReadonlyMap<string, unknown>>(
  read: (
    rows: typeof Rows.Type
  ) => Effect.Effect<Answered<A>, CallFailed, IIIWorker>
) =>
  Atom.transform(
    live(
      (get): Effect.Effect<Answered<A>, CallFailed | SaidHere, IIIWorker> => {
        const asked = get(rowsAsked);
        if (asked === undefined) {
          return Effect.never;
        }
        return asked === FAILED
          ? Effect.fail(new SaidHere({ message: GENERIC }))
          : read(decodeRows(asked));
      },
      [stepsWorkersChanged, accountChanged, checksFinished],
      { complete: ({ all }) => all }
    ),
    (get, answered) => AsyncResult.map(get(answered), ({ rows }) => rows)
  );

/**
 * Why a website cannot start now when nobody tells the page that it can again. A worker that comes
 * back is announced before it has its functions, so the read made then still says it is away.
 */
const PASSING: ReadonlySet<string | undefined> = new Set([
  "browser_unavailable",
  "no_keeper",
  "not_answered",
]);
/** A route that only a change of settings brings up; any other can come back by itself. */
const SETTLED_ROUTES: ReadonlySet<string> = new Set([
  "elsewhere",
  "not_set_up",
]);
const passes = ({ route_state: route, why }: WebOptions) =>
  PASSING.has(why) || (route !== undefined && !SETTLED_ROUTES.has(route));

/** The same for iii's browser: it may be about to come. */
const mayCome = ({ why }: { readonly why?: string | undefined }) =>
  why === "no_browser" || why === "unknown";

/**
 * Whether each website's sign-in can start, asked in one call for all of them when the rows change,
 * a worker comes or goes, an account was checked, and on return from Tailscale. Only an explicit ready answer lets a site
 * start, even if the check after a route change fails.
 */
export const webReadiness = forRows(({ web: asked }) =>
  Effect.gen(function* readiness() {
    const { web } =
      asked.length === 0
        ? { web: [] }
        : yield* call(
            signInReadiness,
            { web: asked.flatMap(([service]) => service ?? []) },
            READ
          );
    const answers = new Map(
      web.map((answer): readonly [string, WebOptions] => [
        answer.service,
        answer,
      ])
    );
    const sites: WebReadiness = new Map(
      asked.map(([service = "", suite = "", name = ""]) => {
        // A site the answer leaves out did not answer.
        const answer = answers.get(service) ?? {
          ready: false,
          why: "not_answered",
        };
        return [suite, webBlock(answer, name) ?? { options: answer }];
      })
    );
    return { all: !web.some(passes), rows: sites };
  })
);

/** Whether a suite's sign-in can open in iii's browser, and if not why, in the page's words. */
export interface HereReadiness {
  readonly ready: boolean;
  /**
   * Why not, said on the row before any click: only for what the person can act on (hereNoteWords),
   * or after a click the browser refused. Absent, the row looks and works as it always did.
   */
  readonly why?: string;
}

const hereAnswers = forRows(({ here: asked }) =>
  Effect.gen(function* readiness() {
    const { here } =
      asked.length === 0
        ? { here: [] }
        : yield* call(
            signInReadiness,
            { here: asked.flatMap(([service]) => service ?? []) },
            READ
          );
    const answers = new Map(here.map((answer) => [answer.service, answer]));
    const rows = new Map(
      asked.map(
        ([service = "", suite = ""]): readonly [string, HereReadiness] => {
          // Not known is not here: the sign-in opens in a new tab, as it always did, and nothing is
          // said, since there is nothing the person can do about it.
          const { ready = false, why } = answers.get(service) ?? {};
          // The page's own sentence for connect's code, never the reason that came with it.
          const words = ready ? undefined : hereNoteWords(why);
          return [
            suite,
            words === undefined ? { ready } : { ready, why: words },
          ];
        }
      )
    );
    return { all: !here.some(mayCome), rows };
  })
);

/**
 * Whether each suite's sign-in through a consent page can open in iii's browser, by suite
 * (connect::accounts::sign-in-readiness, one call for all of them). Asked before the click, so a
 * click that cannot opens a tab of the person's own at once, as the browser requires.
 */
export const canSignInHere = Atom.make((get) => {
  const refused = Object.entries(get(hereRefused));
  return AsyncResult.map(
    get(hereAnswers),
    (answers): ReadonlyMap<string, HereReadiness> =>
      refused.length === 0
        ? answers
        : new Map([
            ...answers,
            ...refused.map(
              ([suite, why]) => [suite, { ready: false, why }] as const
            ),
          ])
  );
});

// Linking a key waits for the service to check it, and a change to an account of the suite waits for
// that: longer than either, so that nothing is said to have failed that then happens.
const WRITE_TIMEOUT = "1 minute";

/** What the agents card last said: what an add or a Revoke did, or why it could not. */
export interface AgentsNotice {
  readonly failed: boolean;
  readonly text: string;
}

/** The agents card's last sentence; an add or a Revoke clears it when it starts. */
export const agentsNotice = Atom.make<AgentsNotice | null>(null).pipe(
  Atom.keepAlive
);

/**
 * Runs one of the agents card's writes: its sentence kept for the card, said out loud when it
 * went through, and the page's own words for why when it did not.
 */
const forAgents = <A, E extends Failure, R>(
  write: Effect.Effect<A, E, R>,
  done: (answer: A) => string,
  failed: string
) =>
  Effect.gen(function* written() {
    const registry = yield* AtomRegistry;
    registry.set(agentsNotice, null);
    yield* connectedFirst.pipe(
      Effect.andThen(inWords(write)),
      Effect.match({
        onFailure: ({ message }) => {
          registry.set(agentsNotice, {
            failed: true,
            text: `${failed} ${message}`,
          });
        },
        onSuccess: (answer) => {
          const text = done(answer);
          registry.set(agentsNotice, { failed: false, text });
          registry.set(
            announcement,
            nextAnnouncement(registry.get(announcement), text)
          );
        },
      })
    );
  });

/** Takes a client of the MCP door back, by its id, said by its label. */
export const revokeMcpClient = consoleRuntime.fn<{
  readonly id: string;
  readonly label: string;
}>()(({ id, label }) =>
  forAgents(
    call(mcpClientsRevoke, { id }, { timeout: WRITE_TIMEOUT }),
    ({ revoked }) => agentRevoked(label, revoked),
    `Couldn't revoke ${label}.`
  )
);

/** Makes a new key for one of iii's own chats whose last one was revoked. */
export const makeOwnKey = consoleRuntime.fn<string>()((label) =>
  forAgents(
    call(mcpClientsMakeOwn, { label }, { timeout: WRITE_TIMEOUT }),
    ({ made }) => ownKeyMade(label, made),
    `Couldn't make a key for ${label}.`
  )
);

const sayAloud = (registry: AtomRegistry, said: BothWays) => {
  registry.set(
    announcement,
    nextAnnouncement(registry.get(announcement), said)
  );
};

/** Clears what an earlier try said on a suite's row. */
const startsAnew = (registry: AtomRegistry, suite: SuiteRow) => {
  registry.set(keyLeft, null);
  const { [suite.id]: _tried, ...tries } = registry.get(websiteTries);
  registry.set(websiteTries, tries);
  const { [suite.id]: had, ...rest } = registry.get(problems);
  if (had !== undefined) {
    registry.set(problems, rest);
  }
};

/**
 * Runs one of the page's writes for a suite: its earlier problem cleared, why it failed kept for
 * the suite, and what it did said out loud. The page reads again when it lands (CHANGES). Answers
 * whether it went through.
 */
const forSuiteSaying = <A, E extends Failure, R>(
  suite: SuiteRow,
  write: Effect.Effect<A, E, R>,
  /** What it did, said out loud, from its answer; nothing where there is nothing to say. */
  doneOf: (answer: A) => BothWays | undefined,
  /** What to do next when it fails, after why: the page's own words. */
  next?: string
) =>
  Effect.gen(function* written() {
    const registry = yield* AtomRegistry;
    startsAnew(registry, suite);
    // A defect is said like any failure, generically; an interruption is left as one.
    return yield* inWords(write, suite.name).pipe(
      Effect.match({
        onFailure: ({ message, open = message }) => {
          registry.set(problems, {
            ...registry.get(problems),
            // A sentence that says to paste the key again already says what to do next: once.
            [suite.id]: bothWays((onStream) =>
              withNext(onStream ? message : open, next)
            ),
          });
          return false;
        },
        onSuccess: (answer) => {
          const done = doneOf(answer);
          if (done !== undefined) {
            sayAloud(registry, done);
          }
          return true;
        },
      })
    );
  });

/** forSuiteSaying with the same words whatever the answer. */
const forSuite = <A, E extends Failure, R>(
  suite: SuiteRow,
  write: Effect.Effect<A, E, R>,
  done: BothWays,
  next?: string
) => forSuiteSaying(suite, write, () => done, next);

/** A web account waiting in iii's Browser panel, whose person pressed Continue on its row. */
export interface ContinueAt {
  readonly suite: SuiteRow;
  readonly account: string;
  readonly service: string;
}

// Continue saves the session web-sessions holds; it waits on nothing outside the engine's workers.
const CONTINUE_TIMEOUT = "30 seconds";

/**
 * Continue on a web account's row (connect::accounts::web-continue), as the banner in its tab: the
 * account event that follows ends the wait. While the sign-in is still being checked the row goes on
 * waiting for its result. When no sign-in of it was waiting any more, the wait
 * ends here and the row says to connect it again.
 */
export const continueSignIn = consoleRuntime.fn<ContinueAt>()(
  ({ account, service, suite }) =>
    Effect.gen(function* continued() {
      const registry = yield* AtomRegistry;
      const row = rowOf(suite, account);
      const listed = row === undefined ? "" : whoAloud(suite, row);
      const naming = (words: (who: string) => string) =>
        saying(listed, (who) => words(who === "" ? suite.name : who));
      const wait = registry
        .get(waitState)
        .waiting.find(
          (entry) =>
            entry.suite === suite.id &&
            entry.account === account &&
            entry.inBrowser?.service === service
        );
      const tries = registry.get(websiteTries);
      yield* forSuite(
        suite,
        call(
          webContinueFn,
          { account, service },
          { timeout: CONTINUE_TIMEOUT }
        ).pipe(
          Effect.flatMap(({ checking, continued: went }) => {
            // Never end a sign-in that is about to finish.
            if (checking === true) {
              if (wait !== undefined) {
                registry.set(waitState, { type: "checking", wait });
              }
              return Effect.void;
            }
            if (wait !== undefined) {
              if (!registry.get(waitState).waiting.includes(wait)) {
                return Effect.void;
              }
              registry.set(waitState, { type: "continued", wait });
            }
            if (went) {
              return Effect.void;
            }
            registry.set(waitState, { suite: suite.id, type: "stop" });
            return Effect.fail(
              saidBothWays(
                naming(
                  (who) =>
                    `No sign-in of ${who} was waiting any more. Connect it again.`
                )
              )
            );
          })
        ),
        naming((who) => `Finishing the ${suite.name} sign-in for ${who}.`)
      );
      // Still the same sign-in: what is said of it now is about that try.
      registry.set(websiteTries, tries);
      registry.refresh(snapshot);
    }),
  { concurrent: true }
);

/**
 * A secret as the page was given it (a client secret, a key, a file's bytes), handed over once:
 * taking it leaves nothing behind. An atom function keeps the last argument it was called with, so
 * the value travels in one of these, which the call empties, and never as a plain field of that
 * argument.
 */
export interface PastedOnce {
  value: string | undefined;
}

/** Holds a pasted value until it is taken. */
export const pastedOnce = (value: string): PastedOnce => ({ value });

/**
 * A write that runs only while the console's own connection is up. The browser SDK holds a call
 * made while it is down and sends it once it is back, after the page gave up on it, so a pasted
 * value could go out long after the person did. Down, the suite is told so at once and `write`
 * never runs. A form can discard its paste here and say what to give again.
 */
const whileConnected =
  <G extends { readonly suite: SuiteRow }, A, E extends Failure, R>(
    write: (given: G) => Effect.Effect<A, E, R>,
    offline?: (given: G) => string
  ) =>
  (given: G) =>
    requireConnected.pipe(
      Effect.matchEffect({
        onFailure: () =>
          forSuite(
            given.suite,
            Effect.fail(
              new SaidHere({ message: offline?.(given) ?? NOT_CONNECTED })
            ),
            ""
          ),
        onSuccess: () => write(given),
      })
    );

/** The console's own connection checked first, its failure in the page's words, for a form. */
const connectedFirst = requireConnected.pipe(
  Effect.mapError(() => new SaidHere({ message: NOT_CONNECTED }))
);

/** The pasted value, once; afterwards the holder is empty. */
const takeOnce = (pasted: PastedOnce) => {
  const { value } = pasted;
  pasted.value = undefined;
  return value;
};

/** The atom keeps its last argument. It must never keep a plain secret. */
export interface AppGiven extends Omit<AppInput, "agents" | "secret"> {
  readonly suite: SuiteRow;
  readonly secret?: PastedOnce;
  readonly agents?:
    | { readonly clientId: string; readonly secret?: PastedOnce }
    | "remove";
  /** The sign-in to start with the app once it is saved. */
  readonly signIn?: SignInStart;
}

const PASTE_AGAIN = "Paste the client secret again.";

/** The app's client for agents as connect takes it; nothing where its secret is gone already. */
const agentsOf = (
  given: NonNullable<AppGiven["agents"]>
): NonNullable<typeof updateClient.input.Type.agents> | undefined => {
  if (given === "remove") {
    return given;
  }
  const { clientId, secret } = given;
  if (secret === undefined) {
    return { client_id: clientId };
  }
  const pasted = takeOnce(secret);
  return pasted === undefined
    ? undefined
    : { client_id: clientId, secret: { pasted } };
};

const writeApp = ({
  agents: givenAgents,
  clientId,
  clientRef,
  makeDefault,
  name,
  secret,
  site,
  suite,
}: AppGiven): Effect.Effect<
  typeof updateClient.output.Type,
  Failure,
  IIIWorker
> => {
  const value = secret === undefined ? undefined : takeOnce(secret);
  if (secret !== undefined && value === undefined) {
    return Effect.fail(new SaidHere({ message: PASTE_AGAIN }));
  }
  const base: Mutable<
    Pick<typeof updateClient.input.Type, "suite" | "secret" | "make_default">
  > = { suite: suite.id };
  if (value !== undefined) {
    base.secret = { pasted: value };
  }
  if (makeDefault) {
    base.make_default = true;
  }
  if (clientRef === undefined) {
    const input: Mutable<typeof addClient.input.Type> = {
      ...base,
      name,
      client_id: clientId,
    };
    if (site !== undefined) {
      input.site = site;
    }
    return call(addClient, input, { timeout: WRITE_TIMEOUT });
  }
  const current = suite.clients?.find((client) => client.ref === clientRef);
  const update: Mutable<typeof updateClient.input.Type> = {
    ...base,
    client_ref: clientRef,
  };
  if (current?.name !== name) {
    update.name = name;
  }
  if (current?.clientId !== clientId) {
    update.client_id = clientId;
  }
  if (givenAgents !== undefined) {
    const agents = agentsOf(givenAgents);
    if (agents === undefined) {
      return Effect.fail(new SaidHere({ message: PASTE_AGAIN }));
    }
    update.agents = agents;
  }
  return call(updateClient, update, { timeout: WRITE_TIMEOUT });
};

/**
 * Keeps an app, then starts the sign-in given with it, so one click does both. The sign-in runs on
 * its own (startSignIn): the save is over, and its form free, once connect has answered.
 */
export const saveApp = consoleRuntime.fn<AppGiven>()(
  (given: AppGiven) =>
    Effect.gen(function* savedThenSignedIn() {
      const registry = yield* AtomRegistry;
      const { signIn: next } = given;
      let started = false;
      yield* whileConnected((app: AppGiven) =>
        forSuiteSaying(
          app.suite,
          writeApp(app).pipe(
            // Neither write can be observed because its input can contain a secret.
            Effect.tap((client) =>
              Effect.sync(() => {
                registry.refresh(snapshot);
                if (next !== undefined) {
                  started = true;
                  const { action: asked } = next;
                  const input = {
                    ...asked.input,
                    client_ref: client.client_ref,
                  };
                  registry.set(startSignIn, {
                    ...next,
                    action: { ...asked, input },
                  });
                }
              })
            )
          ),
          // On a shared screen without the name, which can be somebody's email or made from one.
          (client) =>
            bothWays(
              (onStream) =>
                `Saved ${onStream ? "the OAuth app" : client.name} for ${app.suite.name}.`
            ),
          app.secret === undefined ? undefined : PASTE_AGAIN
        )
      )(given).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            // Nothing was saved, so no sign-in comes for the tab opened for it.
            if (!started) {
              next?.browser?.release?.();
            }
          })
        )
      );
    }),
  { concurrent: true }
);

export const removeApp = consoleRuntime.fn<{
  readonly suite: SuiteRow;
  readonly ref: string;
}>()(
  whileConnected(({ suite, ref }) =>
    forSuite(
      suite,
      call(
        removeClient,
        { suite: suite.id, client_ref: ref },
        { timeout: WRITE_TIMEOUT }
      ),
      `Removed the OAuth client from ${suite.name}.`
    )
  ),
  { concurrent: true }
);

/** A consent the page asks connect for, after the person said replace on a declared row. */
export interface ConsentAsked {
  readonly suite: SuiteRow;
  readonly service: string;
  /** The account whose copy it is for; the default when none. */
  readonly account?: string;
  /**
   * Takes the consent's id, or nothing where connect gave none. Handed over here, since two asked
   * for at once would each be answered with the first one's.
   */
  readonly answer: (consent: string | undefined) => void;
  /** Whether the person still waits for it. */
  readonly isWanted: () => boolean;
}

/**
 * Asks connect for a consent to replace the key kept where one account's copy goes
 * (connect::accounts::replace-consent), which the paste or sign-in then presents. Where connect
 * gives none, why is kept for the suite.
 */
export const consentHere = consoleRuntime.fn<ConsentAsked>()(
  ({ account, answer, isWanted, service, suite }) =>
    Effect.gen(function* consentAsked() {
      const registry = yield* AtomRegistry;
      const asked = yield* connectedFirst.pipe(
        Effect.andThen(
          inWords(
            call(
              replaceConsent,
              account === undefined ? { service } : { account, service },
              { timeout: WRITE_TIMEOUT }
            ),
            suite.name
          )
        ),
        Effect.result
      );
      if (asked._tag === "Success") {
        answer(asked.success.consent);
      } else if (isWanted()) {
        registry.set(problems, {
          ...registry.get(problems),
          [suite.id]: asked.failure.message,
        });
      }
    }).pipe(
      // Whatever came of it, nobody goes on waiting: a second answer changes nothing.
      Effect.ensuring(
        Effect.sync(() => {
          answer(undefined);
        })
      )
    ),
  { concurrent: true }
);

/** A key service's key, given on the page, pasted into a masked field. */
export interface KeyGiven {
  readonly suite: SuiteRow;
  readonly service: string;
  /** The key as pasted, in a holder the call empties; left out, the one saved on the page before and never connected. */
  readonly key?: PastedOnce;
  readonly user?: string;
  /** For a service whose address is each account's own: where this one is. */
  readonly site?: string;
  /** The plain fields beside the key, by name. */
  readonly fields?: Readonly<Record<string, string>>;
  /** For a declared service: the consent connect gave, after the person's yes, to replace a key kept where its copy goes. */
  readonly replace?: string;
  /** The account whose key this replaces: Replace key on that account's row. */
  readonly account?: string;
}

const pasteAgain = (suite: SuiteRow) =>
  suite.keyHere?.labels === undefined
    ? "Paste the key again."
    : "Paste the client secret again.";

/**
 * What a pasted key's row says once connect took it: given, kept, saved without a check (its
 * service cannot check one without using it), or connected.
 */
export const pastedWords =
  (suite: SuiteRow) =>
  (answer: typeof linkNewKey.output.Type): string => {
    if (suite.declared?.kind === "one_time") {
      return `Given to ${suite.name}.`;
    }
    if (!vouched(suite)) {
      return `The ${suite.name} key is kept.`;
    }
    return "proof" in answer && answer.proof === "proved"
      ? `${suite.name} is connected.`
      : `The ${suite.name} key is saved.`;
  };

/** What a refused pasted key says to do next. */
export const TRY_KEY_AGAIN = "To try again, paste the key again.";

/** A pasted key must leave the atom even if the console could not send it. */
const offlineKey = ({ suite, key }: KeyGiven) => {
  if (key === undefined) {
    return NOT_CONNECTED;
  }
  takeOnce(key);
  return `${NOT_CONNECTED} ${pasteAgain(suite)}`;
};

/**
 * Connects an account of a key service in one step (connect::accounts::link-new-key): connect keeps
 * the key, checks it with the service and names the account for whom the service says it is.
 */
export const linkKeyHere = consoleRuntime.fn<KeyGiven>()(
  whileConnected((given: KeyGiven) => {
    const { account, fields, key, replace, service, site, suite, user } = given;
    const input: Mutable<typeof linkNewKey.input.Type> = { service };
    if (user !== undefined) {
      input.user = user;
    }
    if (account !== undefined) {
      input.account = account;
    }
    if (key !== undefined) {
      const value = takeOnce(key);
      if (value === undefined) {
        return forSuite(
          suite,
          Effect.fail(new SaidHere({ message: pasteAgain(suite) })),
          ""
        );
      }
      input.key = value;
    }
    if (site !== undefined) {
      input.site = site;
    }
    if (fields !== undefined) {
      input.fields = fields;
    }
    if (replace !== undefined) {
      input.replace = replace;
    }
    const retry =
      suite.keyHere?.labels === undefined ? TRY_KEY_AGAIN : pasteAgain(suite);
    // The key was taken from the field when it was sent, so trying again means pasting it again.
    // Nobody can observe link-new-key, and a key given once makes no account, so connect raises
    // nothing CHANGES hears: the lists are read again here, which closes the sheet that sent it.
    return forSuiteSaying(
      suite,
      call(linkNewKey, input, { timeout: WRITE_TIMEOUT }).pipe(
        Effect.tap(() =>
          Effect.gen(function* readAgain() {
            const registry = yield* AtomRegistry;
            registry.refresh(snapshot);
            registry.refresh(vaultAccounts);
          })
        )
      ),
      pastedWords(suite),
      key === undefined ? undefined : retry
    );
  }, offlineKey),
  { concurrent: true }
);

/**
 * One of an account's inputs, given on the page: a text or a file's bytes. Either is the secret
 * itself, so it travels in a holder the call empties.
 */
export interface InputGiven {
  readonly suite: SuiteRow;
  readonly service: string;
  readonly account: string;
  /** Who the account is, as its row shows it: what the sentence names, never `account`. */
  readonly who: BothWays;
  readonly input: string;
  readonly label: BothWays;
  /** For one that is for one person: whom the page showed, by id. connect takes it for no other. */
  readonly forId?: string;
  readonly text?: PastedOnce;
  readonly fileBase64?: PastedOnce;
}

/** For an input that is for one person: connect does it for them, or for nobody. */
const meantFor = (forId: string | undefined) =>
  forId === undefined ? {} : { for_id: forId };

/** Keeps one input of an account, or replaces it (connect::inputs::set). */
export const giveInput = consoleRuntime.fn<InputGiven>()(
  whileConnected((given: InputGiven) => {
    const {
      account,
      fileBase64,
      forId,
      input,
      label,
      service,
      suite,
      text,
      who,
    } = given;
    const at = { account, input, service };
    const base = { ...at, ...meantFor(forId) };
    let value: typeof setInput.input.Type = base;
    if (fileBase64 !== undefined) {
      const bytes = takeOnce(fileBase64);
      if (bytes === undefined) {
        return forSuite(
          suite,
          Effect.fail(
            saidBothWays(saying(label, (what) => `Choose ${what} again.`))
          ),
          ""
        );
      }
      value = { ...base, file_base64: bytes };
    } else if (text !== undefined) {
      const typed = takeOnce(text);
      if (typed === undefined) {
        return forSuite(
          suite,
          Effect.fail(
            saidBothWays(saying(label, (what) => `Give ${what} again.`))
          ),
          ""
        );
      }
      value = { ...base, text: typed };
    }
    // Nobody can observe inputs::set, since the value passes through it: the lists are read again
    // here, whether or not connect's own event reaches the page.
    return forSuite(
      suite,
      call(setInput, value, { timeout: WRITE_TIMEOUT }).pipe(
        Effect.tap(() =>
          Effect.gen(function* readAgain() {
            (yield* AtomRegistry).refresh(snapshot);
          })
        )
      ),
      bothWays(
        (onStream) =>
          `${readAs(label, onStream)} is kept for ${personOf(suite, readAs(who, onStream))}.`
      )
    );
  }),
  { concurrent: true }
);

/** Inputs of an account the page stops asking for. */
export interface InputsPutAway {
  readonly suite: SuiteRow;
  readonly account: string;
  readonly inputs: readonly {
    readonly service: string;
    readonly input: string;
    /** Whom the page showed it is for, by id. */
    readonly forId?: string | undefined;
  }[];
}

/** Stops asking for what a refused request wanted (connect::inputs::remove, asked_only). */
export const putAwayInputs = consoleRuntime.fn<InputsPutAway>()(
  ({ account, inputs, suite }) =>
    forSuite(
      suite,
      Effect.all(
        inputs.map(({ forId, input, service }) =>
          call(
            removeInput,
            { account, asked_only: true, input, service, ...meantFor(forId) },
            { timeout: WRITE_TIMEOUT }
          )
        ),
        { discard: true }
      ),
      "Put away. iii asks again when something needs it."
    ),
  { concurrent: true }
);

/** One saved input of an account, to delete. */
export type InputAt = Omit<InputGiven, "fileBase64" | "text">;

/**
 * Deletes one saved input of an account (connect::inputs::remove) and reads the lists again. Its
 * dialog stays open until then, so it answers why when it did not go: the row says nothing of it.
 */
export const deleteInput = consoleRuntime.fn<InputAt>()(
  ({ account, forId, input, label, service, suite, who }) =>
    inWords(
      connectedFirst.pipe(
        Effect.andThen(
          call(
            removeInput,
            { account, input, service, ...meantFor(forId) },
            { timeout: WRITE_TIMEOUT }
          )
        )
      ),
      suite.name
    ).pipe(
      Effect.tap(() =>
        Effect.gen(function* readAgain() {
          const registry = yield* AtomRegistry;
          registry.set(
            announcement,
            nextAnnouncement(
              registry.get(announcement),
              bothWays(
                (onStream) =>
                  `${readAs(label, onStream)} is deleted for ${personOf(suite, readAs(who, onStream))}.`
              )
            )
          );
          registry.refresh(snapshot);
          // It is deleted, whether or not the lists can be read: the page says that itself.
          yield* getResult(registry, snapshot, { suspendOnWaiting: true }).pipe(
            Effect.exit
          );
        })
      ),
      Effect.as<string | undefined>(undefined),
      Effect.catch(({ message }) => Effect.succeed(message))
    ),
  { concurrent: true }
);

/** One account of a suite, as the page acts on it. */
export interface AccountAt {
  readonly suite: SuiteRow;
  /** connect's name for the account: what is sent, never what a sentence says. */
  readonly account: string;
  /** Who the account is, as its row shows it (an email, a login): what a sentence names. */
  readonly who: BothWays;
}

/**
 * The account as a sentence names it: who it is, as its row shows it, or, with no identity,
 * "the Todoist account"; never connect's name for it, which may be one connect made up.
 */
export const personOf = (suite: SuiteRow, who: string): string =>
  who.trim() === "" ? `the ${suite.name} account` : who;

/**
 * The service and which of its accounts, before what is said of it: the service alone where nothing
 * readable tells more, as for its only account while its name is covered.
 */
const serviceAnd = (suite: SuiteRow, who: string): string =>
  who.trim() === "" ? suite.name : ofService(suite.name, who);

/** The same, where the service comes first in the sentence. */
const serviceWith = (suite: SuiteRow, who: string): string => {
  if (who.trim() === "") {
    return suite.name;
  }
  return who.startsWith(`${suite.name} `) ? who : `${suite.name} (${who})`;
};

/** Forgets a suite's last sign-in for several services when it was for this account. */
const forgetAsked = (suite: SuiteRow, account: string) =>
  Effect.gen(function* forgetting() {
    const registry = yield* AtomRegistry;
    const before = registry.get(askedLast);
    if (before.get(suite.id)?.input.account === account) {
      registry.set(askedLast, withoutAsked(before, suite.id));
    }
  });

/** A web account whose sign-in could not be confirmed, and the service its row asks for. */
export interface UnconfirmedAt extends AccountAt {
  readonly service: string;
  /** When the sign-in that is kept of it was kept. */
  readonly since?: string | undefined;
}

/** What a check that did not connect the account says on its row, in the page's words. */
const checkedWords = ({
  retry_after_s: seconds,
  state,
}: typeof webCheckFn.output.Type) => {
  switch (state) {
    case "connected": {
      return "It is connected.";
    }
    case "dropped": {
      return NEW_IS_NO_GOOD;
    }
    case "not_confirmed": {
      return "We still couldn't confirm the sign-in. Check again later, or sign in again.";
    }
    case "still_checking": {
      return "This is taking longer than usual. The row updates when it's done.";
    }
    case "signing_in": {
      return "A sign-in is open. Finish it there first.";
    }
    case "too_soon": {
      const left = seconds ?? 60;
      return `That was checked a moment ago. Try again in ${left} ${left === 1 ? "second" : "seconds"}.`;
    }
    case "needs_sign_in": {
      return "This sign-in can't be used any more. Sign in again.";
    }
    default: {
      return state satisfies never;
    }
  }
};

/** Connect has read the account again when it answers: the row follows, event or not. */
const thenRead = <A, E, R>(write: Effect.Effect<A, E, R>) =>
  Effect.gen(function* read() {
    yield* write;
    (yield* AtomRegistry).refresh(snapshot);
  });

// A check may renew the sign-in first, and the service has 30 seconds to answer each.
const CHECK_TIMEOUT = "90 seconds";

/** Has a website's account checked, which opens the site in a tab, at a person's pace. */
const checkOnSite = (at: typeof webCheckFn.input.Type) =>
  call(webCheckFn, at, { timeout: "150 seconds" });

/** A website's account checked in a tab of its own: anything but connected is said as why. */
const webChecked = (at: typeof webCheckFn.input.Type) =>
  checkOnSite(at).pipe(
    Effect.flatMap((answer) =>
      answer.state === "connected"
        ? Effect.void
        : Effect.fail(new SaidHere({ message: checkedWords(answer) }))
    )
  );

/** Whether an answer names nothing wrong with the account's last check. */
const sound = ({
  check_pending: pending,
  last_error: failed,
}: typeof checkAccount.output.Type): boolean =>
  pending === undefined && failed === undefined;

/** What a check says out loud once it is done; the row says the rest. */
const checkedNow =
  (suite: SuiteRow, whom: BothWays, isInUse: boolean) =>
  (answer: typeof checkAccount.output.Type): BothWays =>
    saying(whom, (who) => {
      const { status } = answer;
      // A connect from before proofs says only what did not work.
      const { proof = sound(answer) ? "proved" : "unreachable" } = answer;
      const called = serviceAnd(suite, who);
      if (status !== "connected") {
        return `${called}${NEEDS[suite.takes === "key" ? "key" : "sign_in"]}`;
      }
      if (proof === "proved") {
        return isInUse
          ? `${called} works.`
          : `${called} was checked. Its row says whether it is used.`;
      }
      return proof === "refused" || proof === "unpaid"
        ? `${called} needs attention.`
        : `${suite.name} couldn't be checked just now.`;
    });

/**
 * Whether nothing in the list, read anew, speaks against an account being used: a declared service's
 * answer says nothing of that. One the list does not come back with is not said to work.
 */
const isUsedNow = (suite: SuiteRow, account: string) =>
  Effect.gen(function* readUse() {
    if (suite.declared === undefined) {
      return true;
    }
    const registry = yield* AtomRegistry;
    registry.refresh(snapshot);
    const lists = yield* getResult(registry, snapshot, {
      suspendOnWaiting: true,
    }).pipe(Effect.option);
    const row = Option.getOrUndefined(lists)?.accounts.find(
      (each) => each.service === suite.id && each.account === account
    );
    return (
      row !== undefined &&
      row.delivery_pending === undefined &&
      row.not_used_by === undefined &&
      row.use_checking === undefined &&
      row.use_missing === undefined
    );
  });

/** Forgets what an earlier check said of an account's sign-in: it is asked about anew. */
const forgetHeard = (suite: SuiteRow, account: string) =>
  Effect.gen(function* heardBefore() {
    const registry = yield* AtomRegistry;
    const { [askedKey(suite.id, account)]: had, ...others } =
      registry.get(askedAgain);
    if (had?.busy === false) {
      registry.set(askedAgain, others);
    }
  });

/**
 * Check now on an account's row: at its service (connect::accounts::check), or for a website, in a
 * tab of its own (connect::accounts::web-check). One for each account, so two checks at once each
 * have their own answer.
 */
export const checkNow = Atom.family(
  ({ account }: { readonly account: string; readonly service: string }) =>
    consoleRuntime.fn<Omit<AccountAt, "account">>()(({ suite, who }) =>
      thenRead(
        forgetHeard(suite, account).pipe(
          Effect.andThen(
            suite.takes === "web"
              ? forSuite(
                  suite,
                  webChecked({ account, service: suite.connect.input.service }),
                  saying(who, (called) => `${serviceAnd(suite, called)} works.`)
                )
              : forSuiteSaying(
                  suite,
                  call(
                    checkAccount,
                    { account, service: suite.id },
                    { timeout: CHECK_TIMEOUT }
                  ).pipe(
                    Effect.flatMap((answer) =>
                      isUsedNow(suite, account).pipe(
                        Effect.map((isInUse) =>
                          checkedNow(suite, who, isInUse)(answer)
                        )
                      )
                    )
                  ),
                  (said) => said
                )
          )
        )
      )
    )
);

/** Each check asks every API its account needs. */
const ACCOUNTS_AT_ONCE = 4;

/**
 * The same for several accounts of a suite, while a person switches something on for them elsewhere:
 * asked again and again, so nothing is said aloud, and one that fails is asked again. Their rows show
 * what came of it.
 */
export const checkQuietly = consoleRuntime.fn<{
  readonly accounts: readonly string[];
  readonly service: string;
}>()(
  ({ accounts, service }) =>
    thenRead(
      Effect.all(
        accounts.map((account) =>
          call(
            checkAccount,
            { account, service },
            { timeout: CHECK_TIMEOUT }
          ).pipe(
            // Swallowed on purpose: the next one, seconds later, says it.
            Effect.ignore
          )
        ),
        { concurrency: ACCOUNTS_AT_ONCE, discard: true }
      )
    ),
  { concurrent: true }
);

/** Check again on a web account's row (connect::accounts::web-check): the account's own answer. */
export const checkAgain = consoleRuntime.fn<UnconfirmedAt>()(
  ({ account, service, since, suite, who }) =>
    Effect.gen(function* again() {
      const registry = yield* AtomRegistry;
      const key = askedKey(suite.id, account);
      if (registry.get(askedAgain)[key]?.busy === true) {
        return;
      }
      const became = (now: AskedAgain) => {
        registry.set(askedAgain, { ...registry.get(askedAgain), [key]: now });
      };
      became({ busy: true });
      startsAnew(registry, suite);
      const { said, state } = yield* inWords(
        checkOnSite({ account, service }),
        suite.name
      ).pipe(
        Effect.match({
          onFailure: ({ message }) => ({
            said: message,
            state: "failed" as const,
          }),
          onSuccess: (answer) => ({
            said: checkedWords(answer),
            state: answer.state,
          }),
        }),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            became({ busy: false });
          })
        )
      );
      sayAloud(
        registry,
        saying(who, (called) => {
          if (state === "connected") {
            return `${serviceAnd(suite, called)} is connected.`;
          }
          return suite.accounts.length > 1 ? saidOf(called, said) : said;
        })
      );
      // The list says that one goes on, and when it is done, where it says that one is kept.
      const isListed =
        state === "connected" ||
        (state === "still_checking" && since !== undefined);
      became(
        isListed
          ? { busy: false }
          : { busy: false, heard: { said, since, state } }
      );
      registry.refresh(snapshot);
    }),
  { concurrent: true }
);

/** Discard on a web account's row (connect::accounts::web-discard): nothing is left to reopen. */
export const discardSignIn = consoleRuntime.fn<UnconfirmedAt>()(
  ({ account, service, suite }) =>
    thenRead(
      forSuite(
        suite,
        call(
          webDiscardFn,
          { account, service },
          // It opens the site in a tab where an older session is left to try.
          { timeout: "150 seconds" }
        ).pipe(
          Effect.tap(
            Effect.gen(function* nothingToReopen() {
              (yield* AtomRegistry).set(waitState, {
                account,
                suite: suite.id,
                type: "discarded",
              });
            })
          )
        ),
        `The ${suite.name} sign-in is discarded.`
      )
    ),
  { concurrent: true }
);

/** What an account in the lists is now, as text to compare, for a press meant for exactly that. */
const accountIn =
  (
    suite: SuiteRow,
    account: string,
    what: (row: Account, lists: Snapshot) => readonly unknown[]
  ) =>
  (lists: Snapshot): string | undefined => {
    const row = lists.accounts.find(
      (each) => each.service === suite.id && each.account === account
    );
    return row === undefined ? undefined : JSON.stringify(what(row, lists));
  };

/** Which account it is and how it stands. */
const standing = (row: Account) => [
  row.connected_at,
  row.default,
  row.identity,
  row.removing,
  row.status,
  row.title,
];

/**
 * What an account's choice of services is made of: what it leaves out, and what is on in each of
 * the person's accounts in its suite and the suites kept apart from it, which are on the same list.
 */
const chosen = (
  {
    account_id,
    agents_tools,
    agents_way,
    identity,
    left_out,
    service,
  }: Account,
  { accounts, services }: Snapshot
) => {
  const suites = new Set([
    service,
    ...services.flatMap(({ apart, suite }) =>
      apart?.with === service ? [suite] : []
    ),
  ]);
  return [
    account_id,
    agents_tools,
    agents_way,
    left_out,
    accounts
      .filter(
        (each) => suites.has(each.service) && each.identity.id === identity.id
      )
      .map((each) => [each.service, each.account, each.services]),
  ];
};

/** Makes one account the suite's default (connect::accounts::set-default). */
export const makeDefault = consoleRuntime.fn<AccountAt>()(
  ({ account, suite, who }) =>
    forSuite(
      suite,
      asShown(
        snapshot,
        accountIn(suite, account, standing),
        "the default is as it was"
      ).pipe(
        Effect.andThen(
          call(
            setDefaultAccount,
            { account, service: suite.id },
            { timeout: WRITE_TIMEOUT }
          )
        )
      ),
      saying(
        who,
        (called) => `${personOf(suite, called)} is ${suite.name}'s default now.`
      )
    ),
  { concurrent: true }
);

/** Changes the name one account is shown by (connect::accounts::rename); its stored name stays. */
export const renameHere = consoleRuntime.fn<
  AccountAt & { readonly to: string }
>()(
  ({ account, suite, to }) =>
    forSuite(
      suite,
      call(
        renameAccount,
        { account, service: suite.id, to },
        { timeout: WRITE_TIMEOUT }
      ),
      bothWays((onStream) => {
        const accounts = suite.accounts.map((row) =>
          row.account === account ? { ...row, title: to } : row
        );
        const called = calledIn({ accounts, live: onStream }, { account });
        // An email typed as the name becomes ada-example-com: it goes by the email again, which on
        // a stream the name gives away as well.
        return renamedTo(
          `The ${suite.name} account`,
          onStream ? to : called.tag,
          called.hidden === true
        );
      })
    ),
  { concurrent: true }
);

/**
 * Takes the name the person gave an account off (connect::accounts::rename without one). Never by
 * giving it its fixed name, which can be ada-example-com.
 */
export const unnameHere = consoleRuntime.fn<AccountAt>()(
  ({ account, suite }) => {
    const row = rowOf(suite, account);
    return forSuite(
      suite,
      call(
        renameAccount,
        { account, service: suite.id },
        { timeout: WRITE_TIMEOUT }
      ),
      bothWays((onStream) =>
        calledAgain(
          `The ${suite.name} account`,
          row && (row.email ?? knownWho(row)),
          onStream
        )
      )
    );
  },
  { concurrent: true }
);

const choiceFailure = (failure: Failure, ready: boolean) =>
  ready &&
  failure instanceof CallFailed &&
  failure.code === "function_not_found"
    ? new SaidHere({
        message:
          "Part of iii has to be restarted before you can change how agents use this account.",
      })
    : failure;

/** Acknowledge only through the change shown when the person pressed the button. */
export const seeAgentsWayHere = consoleRuntime.fn<{
  readonly suite: SuiteRow;
  readonly account: string;
  readonly way: NonNullable<AccountRow["agentsWay"]>;
  readonly again: boolean;
}>()(
  ({ account, again, suite, way }) =>
    Effect.gen(function* acknowledge() {
      const { account_id, went_back } = way;
      const newest = went_back?.at(-1);
      if (went_back === undefined || newest === undefined) {
        return;
      }
      const target = { account, account_id, service: suite.id };
      const options = { timeout: WRITE_TIMEOUT } as const;
      const registry = yield* AtomRegistry;
      let remaining: string | undefined;
      yield* forSuiteSaying(
        suite,
        Effect.gen(function* saveAndMark() {
          if (again) {
            const choice = restoreChoice(way);
            if (choice === undefined || !way.ready) {
              return;
            }
            yield* asShown(
              snapshot,
              accountIn(suite, account, chosen),
              "nothing was saved"
            );
            const answer = yield* call(
              chooseAgentsWay,
              { ...target, ...choice },
              options
            );
            remaining = stillOut(answer.still_out);
          }
          return yield* call(
            agentsWaySeen,
            { ...target, at: newest.at },
            options
          ).pipe(Effect.catchTag("NotInList", () => Effect.void));
        }).pipe(
          Effect.mapError((failure) => choiceFailure(failure, way.ready))
        ),
        (answer) => (answer === undefined ? undefined : "Marked as seen.")
      );
      if (remaining !== undefined) {
        const current = registry.get(problems);
        const previous = current[suite.id];
        const counts = remaining;
        registry.set(problems, {
          ...current,
          [suite.id]:
            previous === undefined
              ? counts
              : bothWays(
                  (onStream) => `${readAs(previous, onStream)} ${counts}`
                ),
        });
      }
      registry.refresh(snapshot);
    }),
  { concurrent: true }
);

/** Save the choice first: leaving out the tools deletes the sign-in needed to choose them. */
export const saveUsesHere = consoleRuntime.fn<AccountAt & UsesChange>()(
  ({ account, leftOut, suite, way, who }) =>
    Effect.gen(function* savingUses() {
      const at = { account, service: suite.id };
      const options = { timeout: WRITE_TIMEOUT } as const;
      let remaining: string | undefined;
      const saved = yield* forSuite(
        suite,
        Effect.gen(function* save() {
          yield* asShown(
            snapshot,
            accountIn(suite, account, chosen),
            "nothing was saved"
          );
          if (way !== undefined) {
            const answer = yield* call(
              chooseAgentsWay,
              { ...at, ...way },
              options
            ).pipe(
              Effect.mapError((failure) =>
                choiceFailure(
                  failure,
                  rowOf(suite, account)?.agentsWay?.ready === true
                )
              )
            );
            remaining = stillOut(answer.still_out);
          }
          if (leftOut === undefined) {
            return;
          }
          const leave = call(
            leaveOutServices,
            { ...at, left_out: [...leftOut] },
            options
          );
          yield* way === undefined
            ? leave
            : inWords(leave, suite.name).pipe(
                Effect.mapError(
                  ({ message }) =>
                    new SaidHere({
                      message: `The choice for agents was saved. Changing the services failed. ${message}`,
                    })
                )
              );
          yield* forgetAsked(suite, account);
        }),
        saying(
          who,
          (called) => `The choices for ${personOf(suite, called)} are saved.`
        )
      );
      // Even a lost answer can mean the choice was kept. Show only what the list confirms.
      if (way !== undefined) {
        (yield* AtomRegistry).refresh(snapshot);
      }
      return { saved, remaining };
    }),
  { concurrent: true }
);

// A web account's session is deleted at web-sessions before the account goes: still on the engine.
const REMOVE_TIMEOUT = "1 minute";

export const removeDescription = action(removeService, {
  timeout: REMOVE_TIMEOUT,
});

/** What became of a removed account's key, where the person would think it deleted. */
const KEY_LEFT = {
  deleted: "",
  kept: " Its key may still be on this server: iii can't tell that nothing else uses it. Whoever runs the server can delete it.",
  later: " Its key couldn't be deleted yet. iii tries again every ten minutes.",
} as const;

/** What was to be done for a removed account first and was not, in connect's words. */
const notDone = ({
  undone,
}: Pick<typeof removeAccount.output.Type, "undone">): string => {
  if (undone === undefined) {
    return "";
  }
  const says = undone.complete
    ? undone.says
    : [
        ...undone.says,
        "iii couldn't find out what became of something planned with it.",
      ];
  return says.map((each) => ` ${each}`).join("");
};

/** What the person would not expect of a removal that went through. */
const leftBy = (
  removed: Pick<typeof removeAccount.output.Type, "key" | "undone">
): string =>
  `${removed.key === undefined ? "" : KEY_LEFT[removed.key]}${notDone(removed)}`;

/** What stayed behind of the account removed last, until the page's next write. No failure. */
export const keyLeft = Atom.make<{
  readonly name: string;
  readonly words: string;
} | null>(null).pipe(Atom.keepAlive);

/** Shows it on the page: what is only said out loud nobody sees. */
const noteLeft = Effect.fnUntraced(function* noteLeft(
  suite: SuiteRow,
  words: string
) {
  (yield* AtomRegistry).set(keyLeft, { name: suite.name, words });
});

/** The accounts whose removal this page asked for: what is done for one first can take a while. */
export const removingNow = Atom.make<readonly Removing[]>([]).pipe(
  Atom.keepAlive
);

/**
 * Marks the account as being removed, and takes the mark back when that did not go through. One that
 * went through keeps it: until the lists are read without the account, however long that takes, its
 * row must not offer anything again.
 */
const whileRemoving =
  (one: Removing, said: BothWays) =>
  <E, R>(removal: Effect.Effect<boolean, E, R>) =>
    Effect.gen(function* marked() {
      const registry = yield* AtomRegistry;
      registry.set(removingNow, [...registry.get(removingNow), one]);
      // The menu it was asked for from is gone: said aloud, for whoever cannot see the row.
      registry.set(
        announcement,
        nextAnnouncement(registry.get(announcement), said)
      );
      yield* removal.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (!(Exit.isSuccess(exit) && exit.value)) {
              registry.set(
                removingNow,
                registry.get(removingNow).filter((each) => each !== one)
              );
            }
            // Where no answer came, only connect knows whether it is still at it.
            registry.refresh(snapshot);
          })
        )
      );
    });

/** Forgets one account and deletes its saved sign-in or key (connect::accounts::remove). */
export const removeHere = consoleRuntime.fn<AccountAt>()(
  ({ account, suite, who }) =>
    forSuiteSaying(
      suite,
      asShown(
        snapshot,
        accountIn(suite, account, standing),
        "nothing was removed"
      ).pipe(
        Effect.andThen(
          call(
            removeAccount,
            { account, service: suite.id },
            { timeout: REMOVE_TIMEOUT }
          )
        ),
        Effect.tap(() => forgetAsked(suite, account)),
        // On the row too: what is said out loud alone is seen by nobody.
        Effect.tap((removed) => {
          const words = leftBy(removed).trim();
          return words === "" ? Effect.void : noteLeft(suite, words);
        })
      ),
      (removed) =>
        saying(
          who,
          (called) =>
            `${serviceWith(suite, called)} is removed.${leftBy(removed)}`
        )
    ).pipe(
      whileRemoving(
        {
          account,
          connectedAt:
            suite.accounts.find((row) => row.account === account)
              ?.connectedAt ?? "",
          suite: suite.id,
        },
        saying(who, (called) => `Removing ${serviceWith(suite, called)}.`)
      )
    ),
  { concurrent: true }
);

/** The open sign-ins this page is ending now, by connect's id: each is asked for once. */
export const endingSignIns = Atom.make<readonly string[]>([]).pipe(
  Atom.keepAlive
);

const whileEnding = <A, E, R>(open: string, ending: Effect.Effect<A, E, R>) =>
  Effect.gen(function* marked() {
    const registry = yield* AtomRegistry;
    registry.set(endingSignIns, [...registry.get(endingSignIns), open]);
    return yield* ending.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          registry.set(
            endingSignIns,
            registry.get(endingSignIns).filter((each) => each !== open)
          );
        })
      )
    );
  });

/** One open website sign-in: its account, connect's id of it, and the service it is for. */
interface OpenAt {
  readonly account: string;
  readonly open: string;
  readonly service: string;
}

/** Has connect end it, which leaves an account that was there before as it was. */
const endOpen = (
  suite: SuiteRow,
  { account, open, service }: OpenAt,
  /** What is said where connect ended nothing. */
  notEnded?: string
) =>
  whileEnding(
    open,
    forSuiteSaying(
      suite,
      call(
        webCancelFn,
        { account, service, sign_in: open },
        { timeout: REMOVE_TIMEOUT }
      ).pipe(
        Effect.tap(({ cancelled }) =>
          cancelled ? forgetAsked(suite, account) : Effect.void
        )
      ),
      ({ cancelled }) =>
        cancelled ? `The ${suite.name} sign-in is cancelled.` : notEnded
    )
  );

/** Until connect has answered a start, and what its Cancel asked for is done. */
const untilOpened = (wait: Waiting) =>
  Effect.gen(function* opened() {
    const registry = yield* AtomRegistry;
    yield* toStream(registry, opening).pipe(
      Stream.filter(
        (starts) =>
          !starts.includes(wait) ||
          // A newer one took its place, which has a Cancel of its own.
          starts
            .slice(starts.indexOf(wait) + 1)
            .some(({ suite }) => suite === wait.suite)
      ),
      Stream.runHead
    );
  });

/** What the row showed when its person pressed Cancel on a website sign-in. */
export interface CancelAt {
  readonly suite: SuiteRow;
  /** Its account, once the lists have it. */
  readonly row: AccountRow | undefined;
  /** This page's own wait for it. The lists may still name the sign-in before it. */
  readonly wait: Waiting | undefined;
}

/** Which open sign-in that is; none when connect does not say. */
const openAt = ({ row, wait }: Omit<CancelAt, "suite">): OpenAt | undefined => {
  const { account, inBrowser } = wait ?? {};
  if (account !== undefined && inBrowser?.open !== undefined) {
    return { account, open: inBrowser.open, service: inBrowser.service };
  }
  const { id: open, service } = row?.openSignIn ?? {};
  return row === undefined || open === undefined || service === undefined
    ? undefined
    : { account: row.account, open, service };
};

/**
 * Cancel on an open website sign-in (connect::accounts::web-cancel): an account that was there before
 * stays as it was. It may have finished as the person pressed: connect then changes nothing, and the
 * lists read again show the account as it is. Pressed while its tab is still opening, it is ended
 * as soon as connect says which one it is.
 */
export const cancelSignIn = consoleRuntime.fn<CancelAt>()(
  ({ row, suite, wait }) =>
    Effect.gen(function* cancelling() {
      if (
        wait !== undefined &&
        (yield* AtomRegistry).get(opening).includes(wait)
      ) {
        cancelledStarts.add(wait);
        const before = row?.openSignIn?.id;
        if (before !== undefined) {
          // The list still names the one this start replaces: nothing is left to cancel there.
          yield* whileEnding(before, untilOpened(wait));
        }
        return;
      }
      const at = openAt({ row, wait });
      if (at !== undefined) {
        yield* thenRead(
          endOpen(
            suite,
            at,
            `Nothing was cancelled. The ${suite.name} row shows how its account is now.`
          )
        );
      }
    }),
  { concurrent: true }
);

/** What the page asks of one MCP account. */
export interface McpAsked {
  readonly service: string;
  readonly label: string;
}

/** Starting an MCP account's sign-in: also the console it is started in, where its tab returns. */
export interface McpStart extends McpAsked {
  readonly console?: string;
  /** Goes on with an account whose adding stopped halfway. */
  readonly resume?: true;
}

/** A new account: the first label to try, and those the page knows are taken. */
export interface McpNew extends McpStart {
  readonly taken: readonly string[];
}

/** A new click on an MCP server's row takes away what its last sign-in said there. */
const mcpClicked = Effect.fnUntraced(function* mcpClicked(service: string) {
  const registry = yield* AtomRegistry;
  const { [service]: _said, ...rest } = registry.get(problems);
  registry.set(problems, rest);
});

/** An account removed: the row no longer waits for a sign-in to that very account. */
const mcpLeft = Effect.fnUntraced(function* mcpLeft({
  label,
  service,
}: McpAsked) {
  const registry = yield* AtomRegistry;
  const server = serverName(service, label);
  if (
    registry.get(waitState).waiting.some((wait) => wait.mcp?.server === server)
  ) {
    registry.set(waitState, { suite: service, type: "stop" });
  }
});

/** A sign-in that took the place of the one the row waits for did not open: that one is over too. */
export const mcpWaitOver = consoleRuntime.fn<McpAsked>()(mcpLeft);

/** The steps of a removal that stopped after the account was signed out. */
const SIGNED_OUT_BEFORE = new Set<McpAccountRefused["step"]>([
  "remove",
  "confirm",
]);

/** One of the MCP accounts' calls, its refusal in the page's own words from connect's code. */
const mcpCall = <A, E extends Failure, R>(
  write: Effect.Effect<A, E, R>,
  explain: (failure: McpAccountRefused) => string = refusalWords
) =>
  connectedFirst.pipe(
    Effect.andThen(() =>
      inWords(
        write.pipe(
          Effect.catchIf(
            (failure) =>
              failure instanceof SignInFailed &&
              failure.said?.id === "connecting.not-yet",
            () =>
              Effect.gen(function* refreshService() {
                // Only the service list supplies the registered explanation.
                (yield* AtomRegistry).refresh(snapshot);
                return yield* new SaidHere({
                  message: "This service cannot be connected yet.",
                  serviceNotReady: true,
                });
              })
          ),
          Effect.mapError((failure) =>
            failure instanceof McpAccountRefused
              ? new SaidHere({ message: explain(failure) })
              : failure
          )
        )
      )
    ),
    // A failed approval or removal can still change the list.
    Effect.ensuring(
      Effect.gen(function* refreshMcpAccounts() {
        (yield* AtomRegistry).refresh(mcpAccountRows);
      })
    )
  );

/** Longer than a server that hangs can hold a check: connect's own limits end it before. */
const MCP_CHECK_TIMEOUT = "5 minutes";

/**
 * Check now on an MCP account: whether connect asked its server. The list says what came of it;
 * where nothing was asked it stands as it did, and no event says so.
 */
export const checkMcpAccount = Atom.family(
  (account: typeof mcpAccountsCheck.input.Type) =>
    consoleRuntime.fn<null>()(() =>
      call(mcpAccountsCheck, account, { timeout: MCP_CHECK_TIMEOUT }).pipe(
        Effect.map(({ checked }) => checked),
        // Swallowed on purpose: the row says that it couldn't be checked just now.
        Effect.orElseSucceed(() => false),
        Effect.tap(
          Effect.gen(function* read() {
            (yield* AtomRegistry).refresh(mcpAccountRows);
          })
        )
      )
    )
);

// Separate atoms keep simultaneous browser sign-ins bound to their own tabs.
export const manageMcpAccount = Atom.family((server: string) =>
  consoleRuntime.fn<Omit<typeof mcpAccountsManage.input.Type, "server">>()(
    (request) =>
      mcpCall(
        call(
          mcpAccountsManage,
          { ...request, server },
          { timeout: WRITE_TIMEOUT }
        ),
        manualRefusal
      )
  )
);

const addOnce = (asked: McpStart) =>
  call(mcpAccountsAdd, asked, { timeout: WRITE_TIMEOUT });

/**
 * Goes on adding an MCP account (connect::mcp-accounts::add, resumed): the address where the person signs it in. One
 * atom per service, so starting one service's sign-in does not stop another's.
 */
export const resumeMcpAccount = Atom.family((_service: string) =>
  consoleRuntime.fn<McpStart>()((asked) =>
    mcpClicked(asked.service).pipe(
      Effect.andThen(mcpCall(addOnce({ ...asked, resume: true })))
    )
  )
);

/** Asks connect for a new account under the first label nothing has, past those it says are taken. */
const addUnderFree = (
  { taken, ...asked }: McpNew,
  refused: readonly string[] = []
): ReturnType<typeof addOnce> =>
  addOnce(asked).pipe(
    Effect.catchTag("McpAccountRefused", (failure) => {
      const tried = [...refused, asked.label];
      const label = nextLabel(asked.service, taken, tried, failure.code);
      return label === null
        ? Effect.fail(failure)
        : addUnderFree({ ...asked, label, taken }, tried);
    })
  );

/** Connects a new MCP account, under a label nothing has. One atom per service too. */
export const connectMcpAccount = Atom.family((_service: string) =>
  consoleRuntime.fn<McpNew>()((asked) =>
    mcpClicked(asked.service).pipe(Effect.andThen(mcpCall(addUnderFree(asked))))
  )
);

/** Signs an MCP account in again: the address where the person does. One atom per service too. */
export const signInMcpAccount = Atom.family((_service: string) =>
  consoleRuntime.fn<McpStart>()((asked) =>
    mcpClicked(asked.service).pipe(
      Effect.andThen(
        mcpCall(call(mcpAccountsSignIn, asked, { timeout: WRITE_TIMEOUT }))
      )
    )
  )
);

/** Gives an MCP account the name the page shows for it. */
export const renameMcpAccount = consoleRuntime.fn<
  typeof mcpAccountsRename.input.Type
>()((asked) =>
  mcpClicked(asked.service).pipe(
    Effect.andThen(
      mcpCall(call(mcpAccountsRename, asked, { timeout: WRITE_TIMEOUT }))
    )
  )
);

/** Removes an MCP account connect added. */
export const removeMcpAccount = consoleRuntime.fn<McpAsked>()((asked) =>
  mcpClicked(asked.service).pipe(
    Effect.andThen(
      mcpCall(
        call(mcpAccountsRemove, asked, { timeout: WRITE_TIMEOUT }).pipe(
          Effect.tapError((failure) =>
            failure instanceof McpAccountRefused &&
            SIGNED_OUT_BEFORE.has(failure.step)
              ? mcpLeft(asked)
              : Effect.void
          )
        )
      )
    ),
    Effect.tap(() => mcpLeft(asked))
  )
);

type ServerPress =
  | {
      readonly action: "add";
      readonly reply: ServerReply;
      readonly address: PastedOnce;
      readonly console: string;
    }
  | {
      readonly action: "add";
      readonly reply: ServerReply;
      readonly proposal: string;
      readonly console: string;
    }
  | {
      readonly action: "dismiss";
      readonly proposal: string;
      readonly host: string;
    }
  | {
      readonly action: "remove";
      readonly server: string;
      readonly revision: string;
    };

export interface ServerProblem {
  readonly said: string;
  readonly service?: string;
}

export type ServerAdded = typeof mcpServersAdd.output.Type;

// A tab opened for a newly added server is the same one on its row and in each pane.
export const serverTabOpened = Atom.family((_attempt: string) =>
  Atom.make(false)
);

export const serverReply = () => Atom.make<ServerChange>({});
type ServerReply = ReturnType<typeof serverReply>;

interface ServerChange {
  readonly busy?: ServerPress["action"];
  readonly added?: ServerAdded;
  readonly problem?: ServerProblem;
}

// The same press in two panes must still send just once. A pasted address never
// serves as a key: it might have a credential in it.
export const serverChanges = Atom.make<ReadonlyMap<string, ServerChange>>(
  new Map()
);
export const ADDRESS_FORM = "add/address";

const serverWrite = (press: ServerPress) => {
  const options: CallOptions = { timeout: WRITE_TIMEOUT };
  switch (press.action) {
    case "add": {
      const input =
        "proposal" in press
          ? { proposal: press.proposal, console: press.console }
          : { address: takeOnce(press.address) ?? "", console: press.console };
      return call(mcpServersAdd, input, options).pipe(
        Effect.map((added): ServerChange => ({ added }))
      );
    }
    case "dismiss": {
      return call(
        mcpServersDismiss,
        { proposal: press.proposal },
        options
      ).pipe(Effect.as<ServerChange>({}));
    }
    case "remove": {
      return call(
        mcpServersRemove,
        { server: press.server, revision: press.revision },
        options
      ).pipe(Effect.as<ServerChange>({}));
    }
    default: {
      return press satisfies never;
    }
  }
};

const writeServer = consoleRuntime.fn<{ key: string; press: ServerPress }>()(
  ({ key, press }) =>
    Effect.gen(function* write() {
      const registry = yield* AtomRegistry;
      const request = serverWrite(press);
      const result = yield* connectedFirst.pipe(
        Effect.andThen(() => request),
        Effect.catch((error) => {
          if (error instanceof McpServerRefused) {
            const said = serverRefusal(error.code);
            const problem =
              error.code === "known_service" && error.service !== undefined
                ? { said, service: error.service }
                : { said };
            return Effect.succeed<ServerChange>({ problem });
          }
          const said =
            press.action === "add" && noAnswer(error) ? NO_ANSWER : NOT_THROUGH;
          return Effect.succeed<ServerChange>({ problem: { said } });
        })
      );
      if (press.action === "dismiss" && result.problem === undefined) {
        registry.set(announce, dismissed(press.host));
      }
      const entries = new Map(registry.get(serverChanges));
      entries.delete(key);
      if (press.action === "add") {
        // A later form, or another pane, never inherits this form's answer.
        registry.set(press.reply, result);
        if (result.added?.next === "sign_in") {
          entries.set(`pending/${result.added.server}`, result);
        }
      }
      if (result.problem !== undefined && key !== ADDRESS_FORM) {
        entries.set(key, result);
      }
      registry.set(serverChanges, entries);
      // Even a lost answer or a refusal can leave a row to finish.
      registry.refresh(mcpAccountRows);
    }),
  { concurrent: true }
);

export const changeServer = Atom.writable(
  () => null,
  (ctx, press: ServerPress) => {
    let key = ADDRESS_FORM;
    if ("proposal" in press) {
      key = press.proposal;
    } else if (press.action === "remove") {
      key = `remove/${press.server}`;
    }
    const entries = ctx.get(serverChanges);
    if (entries.get(key)?.busy !== undefined) {
      return;
    }
    ctx.set(serverChanges, new Map(entries).set(key, { busy: press.action }));
    ctx.set(writeServer, { key, press });
  }
);
