// What the page's rows are called and which tab each is under, from what suitesOf hands it. An
// account's state is one-flow/status.ts's. Plain data, so its tests need no browser; nothing here
// decides what connect does.
import { logoOf } from "service-logos";

import { isEmail } from "../../src/identity-filter.ts";
import { accountWords } from "./account-words.ts";
import { bothWays } from "./both-ways.ts";
import type { BothWays } from "./both-ways.ts";
import { aloud, atService, calledAmong, openly } from "./called.ts";
import type { Called } from "./called.ts";
import {
  canReconnect,
  cantCheck,
  declaredAccountLine,
  declaredStanding,
  followedAccount,
  takesNoKey,
  vouched,
  waitsForApis,
  waitsOnPage,
} from "./declared.ts";
import {
  askedAhead,
  failsUntilFixed,
  knownWho,
  tidyName,
  lacksInput,
  proven,
  wantedNow,
} from "./suites.ts";
import type { AccountRow, OAuthApp, SuiteRow } from "./suites.ts";

/** Quiet text under a row: what it needs next, where a thing comes from. */
export const QUIET = "text-muted-foreground text-sm text-pretty";

/** What Check again and Discard ask for: nothing on an account that has no such sign-in. */
export const unconfirmedAt = (suite: SuiteRow, row: AccountRow) => {
  const asked = row.kept ?? row.unconfirmed;
  return asked === undefined
    ? undefined
    : {
        account: row.account,
        service: asked.service,
        since: row.kept?.since,
        suite,
        who: whoAloud(suite, row),
      };
};

/** What an account's name is worked out from. */
export type NamedRow = Pick<
  AccountRow,
  | "account"
  | "appNames"
  | "connectedAt"
  | "displayName"
  | "fromEmail"
  | "email"
  | "named"
  | "nameless"
  | "serviceName"
  | "title"
  | "who"
  | "whoUnknown"
> & {
  readonly place?: string | undefined;
};
interface NamedRows {
  readonly accounts: readonly NamedRow[];
  /** The console is on a stream or a shared screen. */
  readonly live?: boolean | undefined;
}

/**
 * An account's name as its lists have it: the one the person gave it, with who it is at the service;
 * until it has one, who it is at the service. It may be an email or a phone number, so the page
 * compares and searches it, and shows what calledIn says.
 */
export interface AccountTitle {
  readonly title: string;
  readonly who?: string;
}

export const accountTitle = (row: NamedRow): AccountTitle => {
  const who = knownWho(row);
  if (row.title !== undefined) {
    return who === undefined ? { title: row.title } : { title: row.title, who };
  }
  if (!row.named) {
    // Never a login where the email is known. One with neither goes by its service.
    const own = who === undefined ? undefined : (row.email ?? who);
    return { title: row.displayName ?? own ?? row.serviceName ?? "Account" };
  }
  return who === undefined || row.account === who
    ? { title: row.account }
    : { title: row.account, who };
};

/** Whether the person gave the account its name, with Rename or as they made it. */
export const hasGivenName = ({
  named,
  title,
}: Pick<NamedRow, "named" | "title">): boolean => named || title !== undefined;

/** Whether an account has no name but its service's. */
export const isNameless = (row: NamedRow): boolean =>
  row.title === undefined && row.nameless !== undefined;

type Names = ReturnType<typeof calledAmong>;

/** Each list's names, worked out once for each mode: every row of a service asks for its own. */
const known = {
  live: new WeakMap<readonly NamedRow[], Names>(),
  open: new WeakMap<readonly NamedRow[], Names>(),
};

const calledOn = (accounts: readonly NamedRow[], live: boolean) => {
  const called = calledAmong(
    accounts
      .toSorted(
        (a, b) =>
          a.connectedAt.localeCompare(b.connectedAt) ||
          a.account.localeCompare(b.account)
      )
      .map((row) => {
        const { title } = accountTitle(row);
        return {
          id: row.account,
          name: isNameless(row) ? (row.nameless?.name ?? title) : title,
          who: knownWho(row),
          fromEmail: row.fromEmail,
          appNames: row.appNames,
          email: row.email,
          isGiven: hasGivenName(row),
          service: isNameless(row) ? row.nameless?.service : undefined,
          place: row.place,
        };
      }),
    live
  );
  known[live ? "live" : "open"].set(accounts, called);
  return called;
};

/** What an account goes by on its service's row, where the service is named already. */
export const calledIn = (
  { accounts, live = false }: NamedRows,
  { account }: Pick<NamedRow, "account">
): Called =>
  (known[live ? "live" : "open"].get(accounts) ?? calledOn(accounts, live)).get(
    account
  ) ?? openly("Account");

/**
 * An account as the page's messages name it, beside its service's name; empty where that says as
 * much: for one that goes by it, and live for the service's only one while its name is covered or it
 * has none. One nobody named goes by its row's name, never by connect's (Shop website 2).
 */
export const whoAloud = ({ accounts }: NamedRows, row: NamedRow): BothWays =>
  bothWays((live) => {
    const called = calledIn({ accounts, live }, row);
    if (!live) {
      return aloud(called, "");
    }
    return called.hidden === true || isNameless(row)
      ? aloud({ ...called, hidden: true }, "")
      : accountTitle(row).title;
  });

/** An account already on the suite's row; undefined for a new one. */
export const rowOf = (
  suite: SuiteRow,
  account: string | undefined
): AccountRow | undefined =>
  suite.accounts.find((each) => each.account === account);

export const renameInput = (
  suite: SuiteRow,
  row: AccountRow,
  given: string
) => ({
  account: row.account,
  suite,
  to: tidyName(given),
  ...(isEmail(given) && { from_email: true as const }),
  who: whoAloud(suite, row),
});

export const accountAt = (suite: SuiteRow, row: AccountRow): string =>
  atService(calledIn(suite, row).tag, suite.name);

export const removalWords = (suite: SuiteRow): string => {
  if (suite.removalEnds === true && suite.accounts.length > 1) {
    return `This ends this account's sign-in at ${suite.name} and deletes it here. Your other ${suite.name} accounts stay. If this one is active, another takes over, and ${suite.name} stops here until that one works.`;
  }
  if (suite.removalEnds === true) {
    return `This ends the sign-in at ${suite.name} and deletes the account here. Everything that uses ${suite.name} through this server stops, coding agents included.`;
  }
  if (suite.takes === "key" || suite.declared !== undefined) {
    return `This deletes the account and its key here, if iii can tell that nothing else uses the key. The key stays valid at ${suite.name} until you revoke it there.`;
  }
  if (suite.takes === "web") {
    return `This removes the account and its saved session here. It doesn't sign you out at ${suite.name}.`;
  }
  return `This deletes the account and its saved sign-in here. ${suite.name} may still list the app as allowed. You can remove it there.`;
};

/**
 * What a rename leaves working. Calls can use the title an account has, which stops with the next
 * one; a website's worker knows only the stored name, so nothing is set to its title.
 */
export const renameWords = (
  { takes }: Pick<SuiteRow, "takes">,
  { account, title }: Pick<AccountRow, "account" | "title">
): string =>
  title === undefined || takes === "web"
    ? `Only the name shown here changes. Everything set to use this account keeps working, under its fixed name ${account}.`
    : `Anything set to the name ${title} has to change. It still goes by its fixed name ${account}.`;

/** An account not known to work whose sign-in is open: that, before any check of what it had. */
export const waits = (row: AccountRow) =>
  row.openSignIn !== undefined && (row.needsPerson || !proven(row));

/**
 * How old a worker's last word on an account may be before its row says it couldn't be checked. A
 * worker says how an account is every hour, or as often as it is set to, two and a half hours apart
 * at most (messages-bridges' settings), and nothing while its network does not answer.
 */
const REPORT_STANDS_MS = 3 * 60 * 60_000;

/** Whether a worker has gone quiet about an account it once reported on. */
export const reportIsOld = (at: string | undefined, now: number): boolean =>
  at !== undefined && now - Date.parse(at) > REPORT_STANDS_MS;

/**
 * Whether the person can have an account checked now: one that needs nobody and that something can
 * check. A key only its own part of the server uses is checked by connect's schedule alone.
 */
export const canCheckNow = (suite: SuiteRow, row: AccountRow): boolean =>
  !row.needsPerson &&
  row.unconfirmed === undefined &&
  // Asked about now, it answers for the sign-in kept beside it, which has a button of its own.
  row.kept === undefined &&
  row.openSignIn === undefined &&
  row.renewalBlocked !== true &&
  row.proof !== undefined &&
  row.proof !== "none" &&
  row.proof !== "checking" &&
  suite.readBy === undefined &&
  !cantCheck(suite, row);

/** What an account nothing has shown to work yet says: whether iii goes on asking, or nothing can. */
export const unprovenLine = (suite: SuiteRow, row: AccountRow): string => {
  if (row.proof === undefined || row.proof === "none") {
    return suite.shownByUse === true
      ? `It shows as connected once ${suite.name} has answered.`
      : "Nothing here can check this account yet.";
  }
  if (row.checkEnded !== true) {
    return `${suite.name} hasn't confirmed this account yet. iii keeps trying.`;
  }
  const line = `${suite.name} hasn't confirmed this account.`;
  return canCheckNow(suite, row) ? `${line} Check it now.` : line;
};

/** The app an account signs in through: the one connect names for it, or the only one there is. */
export const appOf = (
  { clients = [] }: SuiteRow,
  row: AccountRow
): OAuthApp | undefined => {
  const own = clients.filter(({ accounts }) => accounts.includes(row.account));
  const [app, another] = own.length > 0 ? own : clients;
  return another === undefined ? app : undefined;
};

/** Where the client secret an account's app lost can be given again. */
export type SecretPlace =
  /** In the form of that app. */
  | { readonly at: "app"; readonly app: OAuthApp }
  /** Signing in again, which asks for an app first: none is left. */
  | { readonly at: "sign-in" }
  /** Among the OAuth apps, under a service's name: which of them it was is not known here. */
  | { readonly at: "apps"; readonly of: string };

/**
 * Where to give the client secret an account waits for, if that is what it needs. None where
 * something else keeps it from being used, or where nothing true can be said of where.
 */
export const secretPlace = (
  suite: SuiteRow,
  row: AccountRow
): SecretPlace | undefined => {
  const noSignIns = suite.notYet !== undefined || row.renewalBlocked === true;
  // A default still to be put in use waits for the secret itself: writing its copy renews it. One
  // that isn't used ends without the secret all the same.
  const { deliveryPending: _pending, notUsedBy: _unused, ...rest } = row;
  if (
    row.trouble !== "app_secret_missing" ||
    row.siteBlocked === true ||
    cantCheck(suite, row) ||
    // The secret renews an account whose service takes no new sign-in, but signs none in again.
    (row.needsPerson && noSignIns) ||
    // Its row says what a declared one waits for first, such as to be allowed.
    (!row.needsPerson && declaredAccountLine(suite, rest) !== undefined)
  ) {
    return;
  }
  const app = appOf(suite, row);
  if (app !== undefined) {
    return { app, at: "app" };
  }
  if (suite.appSetupOn !== undefined) {
    return { at: "apps", of: suite.appSetupOn };
  }
  if (
    suite.needsApp !== undefined &&
    !noSignIns &&
    suite.cannotStart === undefined &&
    row.unconfirmed === undefined &&
    !takesNoKey(suite)
  ) {
    return { at: "sign-in" };
  }
  // One that needs a sign-in can go through another app then.
  return suite.clients === undefined || row.needsPerson
    ? undefined
    : { at: "apps", of: suite.name };
};

/** Said where none of what an account has on can be signed in now, and no other is asked for. */
export const NOTHING_TO_RENEW =
  "Nothing this account is used for can be signed in right now.";

/**
 * Whether an account has something to sign in again: a service it has on, an open sign-in to start
 * over, a key to give, or an app to give first. A service the person left out is none.
 */
export const renews = (suite: SuiteRow, row: AccountRow): boolean =>
  row.again !== undefined ||
  row.openSignIn !== undefined ||
  suite.keyHere !== undefined ||
  suite.needsApp !== undefined;

/** What is wrong with an account, in one line under it; none while nothing is, or its badge says it. */
export const noteOf = (
  suite: SuiteRow,
  row: AccountRow
): string | undefined => {
  if (row.told === undefined) {
    return undefined;
  }
  const { account, service, waiting } = row.told;
  const words = cantCheck(suite, row)
    ? undefined
    : accountWords(service, account, {
        appSetup: appOf(suite, row) !== undefined,
        appSetupOn: suite.appSetupOn,
        checkNow: canCheckNow(suite, row),
        signInAgain: row.settling === true || canReconnect(suite, row),
      });
  // One that needs the person but can't be signed in yet says why it can't, too.
  return waiting !== undefined && words !== undefined && row.needsPerson
    ? `${words} ${waiting}`
    : (waiting ?? words);
};

/**
 * An account that works and whose credential is in use: not one whose copy waits on another key,
 * or is not confirmed to hold it, nor one nobody knows yet to be used, nor one its service cannot use until the person gives an input.
 */
const inUse = (row: AccountRow): boolean =>
  !row.needsPerson &&
  row.reviewUnknown !== true &&
  row.deliveryPending !== true &&
  row.copyMissing !== true &&
  !failsUntilFixed(row) &&
  row.apisOff === undefined &&
  !lacksInput(row) &&
  row.useChecking !== true &&
  !waitsOnPage(row);

/**
 * The suite's accounts in use. Where its copy follows the default account, another that still works
 * gives the server nothing.
 */
const accountsInUse = (suite: SuiteRow): readonly AccountRow[] => {
  const chosen = followedAccount(suite);
  return chosen !== undefined && !inUse(chosen)
    ? []
    : suite.accounts.filter(inUse);
};

/** Whether an account of the suite works now, as connect can vouch for it. */
const works = (suite: SuiteRow): boolean =>
  vouched(suite) && accountsInUse(suite).some(proven);

/**
 * Whether an account waits for its app's client secret, or for its APIs to be switched on. The list
 * at the top names it too, for the APIs only where its row says nothing else first.
 */
const waitsAtProvider = (suite: SuiteRow): boolean =>
  suite.accounts.some(
    (row) => secretPlace(suite, row) !== undefined || waitsForApis(suite, row)
  );

/**
 * Whether a suite needs the person: an account to sign in again, or an input asked for now; a declared row by where it stands (declaredStanding).
 */
export const needsAttention = (suite: SuiteRow): boolean => {
  if (waitsAtProvider(suite)) {
    return true;
  }
  const standing = declaredStanding(suite);
  if (standing !== undefined) {
    return standing === "attention";
  }
  // No account makes up for what works without one.
  if (suite.without?.state === "not_working") {
    return true;
  }
  return (
    suite.notYet === undefined &&
    // A service nobody connected yet needs nobody: its app is the first step of connecting it.
    // One with accounts that lost its app cannot sign any of them in again.
    ((suite.needsApp !== undefined && suite.accounts.length > 0) ||
      suite.accounts.some(
        (row) =>
          row.needsPerson ||
          waitsOnPage(row) ||
          failsUntilFixed(row) ||
          row.inputs.some(wantedNow) ||
          // The account works on, and something waits for the person all the same.
          row.inputs.some(askedAhead)
      ))
  );
};

/**
 * Whether a suite is done: an account works, or what needs none does; a declared row's key Kept or
 * Connected. A suite whose accounts nothing has proved yet is not done, nor needs the person: it is
 * under All alone, and the Services line does not count it connected, until its service has
 * answered.
 */
export const done = (suite: SuiteRow): boolean => {
  if (suite.without?.state === "working") {
    return true;
  }
  const standing = declaredStanding(suite);
  return standing === undefined ? works(suite) : standing === "done";
};

/**
 * Whether a suite is the person's to start: nothing connected yet, and they can. One that works in
 * part without an account is there already.
 */
const available = (suite: SuiteRow): boolean => {
  const standing = declaredStanding(suite);
  return standing === undefined
    ? suite.accounts.length === 0 &&
        suite.notYet === undefined &&
        suite.without === undefined
    : standing === "available";
};

/** The page's tabs, each with the suites under it. */
export type Tab = "all" | "attention" | "connected" | "available";

const anyNeedsAttention = (suite: SuiteRow) =>
  needsAttention(suite) || suite.otherWays?.some(needsAttention) === true;

const anyDone = (suite: SuiteRow) =>
  done(suite) || suite.otherWays?.some(done) === true;

export const suitesUnder = (
  suites: readonly SuiteRow[],
  tab: Tab,
  keep?: ReadonlySet<string>
): readonly SuiteRow[] => {
  if (tab === "attention") {
    return suites.filter(
      (row) => anyNeedsAttention(row) || keep?.has(row.id) === true
    );
  }
  if (tab === "connected") {
    return suites.filter((row) => anyDone(row) || keep?.has(row.id) === true);
  }
  if (tab === "available") {
    return suites.filter(
      (row) =>
        keep?.has(row.id) === true ||
        (available(row) &&
          row.otherWays?.some((way) => done(way) || needsAttention(way)) !==
            true)
    );
  }
  return suites;
};

/** A worker as a person reads it: its service's name when it is a service, else its own name. */
export const workerName = (worker: string): string => logoOf(worker).title;
