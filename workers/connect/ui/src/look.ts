// How a row looks, from what suitesOf hands the page: the status a suite's or an account's row
// shows, which tab a suite is under, and a worker's name as a person reads it. Plain data, so its
// tests need no browser; nothing here decides what connect does.
import type { ConnectionStatus } from "console-blocks/blocks/settings";
import { logoOf } from "service-logos";

import { accountWords } from "./account-words.ts";
import {
  canReconnect,
  cantCheck,
  dayOf,
  declaredAccountLook,
  declaredLook,
  declaredStanding,
  vouched,
  waitsOnPage,
  waitsOnSignIn,
} from "./declared.ts";
import {
  failsUntilFixed,
  knownWho,
  lacksInput,
  proven,
  wantedNow,
} from "./suites.ts";
import type { AccountRow, SuiteRow } from "./suites.ts";

/** Quiet text under a row: what it needs next, where a thing comes from. */
export const QUIET = "text-muted-foreground text-sm text-pretty";

/** What the inputs no function wants now are called, in an account's menu and over its sheet. */
export const EXTRAS = "Extra files and passwords";

/** A row's status, with the words shown in place of the status's own when it has them. */
export interface Look {
  readonly status: ConnectionStatus;
  readonly label?: string;
}

const NEEDS_ATTENTION: Look = { label: "Needs attention", status: "error" };
/** Its service refuses the account, or wants it paid for: the sentence under it says which. */
const FAILED: Look = { label: "Error", status: "error" };
const NOT_CONFIRMED: Look = { label: "Not confirmed", status: "error" };
const NEEDS_SIGN_IN: Look = { label: "Needs sign-in", status: "error" };
const WAITING: Look = {
  label: "Waiting for you to sign in",
  status: "importing",
};

/**
 * The tags under an account's title: Default only beside another account, then its labels. Its
 * name is its title (accountTitle), never a tag.
 */
export interface AccountTags {
  readonly isDefault: boolean;
  readonly labels: readonly string[];
}

export const accountTags = (suite: SuiteRow, row: AccountRow): AccountTags => ({
  isDefault: row.isDefault && suite.accounts.length > 1,
  labels: row.labels,
});

/** What Check again and Discard ask for: nothing on an account that has no such sign-in. */
export const unconfirmedAt = (suite: SuiteRow, row: AccountRow) =>
  row.unconfirmed === undefined
    ? undefined
    : {
        account: row.account,
        service: row.unconfirmed.service,
        suite,
        who: accountTitle(row).title,
      };

/**
 * How an account is titled on its row: the name the person gave it, with who it is at the service
 * under it; until it has one, who it is at the service.
 */
/** What an account's row is titled, and who it is at the service under that when it says. */
export interface AccountTitle {
  readonly title: string;
  readonly who?: string;
}

export const accountTitle = (row: AccountRow): AccountTitle => {
  const who = knownWho(row);
  if (row.title !== undefined) {
    return who === undefined ? { title: row.title } : { title: row.title, who };
  }
  if (!row.named) {
    return { title: row.displayName ?? who ?? row.serviceName ?? "Account" };
  }
  return who === undefined || row.account === who
    ? { title: row.account }
    : { title: row.account, who };
};

/** What an account already on the suite's row is titled; undefined for a new one. */
export const rowTitle = (
  suite: SuiteRow,
  account: string | undefined
): string | undefined => {
  const row = suite.accounts.find((each) => each.account === account);
  return row === undefined ? undefined : accountTitle(row).title;
};

export const renameInput = (suite: SuiteRow, row: AccountRow, to: string) => ({
  account: row.account,
  suite,
  to,
  who: accountTitle(row).title,
});

export const accountAt = (suite: SuiteRow, row: AccountRow): string =>
  `${accountTitle(row).title} at ${suite.name}`;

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
 * What Rename starts from: connect's name for the account only once the person chose it; else an
 * empty field, the account's identity as its hint.
 */
export const renameStart = (
  row: AccountRow
): { readonly initial: string; readonly placeholder: string } =>
  row.named || row.title !== undefined
    ? { initial: row.title ?? row.account, placeholder: "work" }
    : { initial: "", placeholder: accountTitle(row).title };

const CHECKING: Look = { label: "Checking…", status: "importing" };
const NOT_CHECKED: Look = { label: "Not checked", status: "disconnected" };

/** An account not known to work whose sign-in is open: that, before any check of what it had. */
const waits = (row: AccountRow) =>
  row.openSignIn !== undefined && (row.needsPerson || !proven(row));

/** How an account that needs nobody reads: by what shows that it works, and nothing else. */
const proofLook = (row: AccountRow): Look => {
  if (proven(row)) {
    return { status: "connected" };
  }
  if (failsUntilFixed(row)) {
    return FAILED;
  }
  // Nothing is being checked while its trouble stops that, and its line says which.
  if (row.trouble !== undefined) {
    return NOT_CHECKED;
  }
  // Not confirmed yet is still being checked, for as long as connect asks; its line says why.
  return row.proof === "checking" ||
    (row.proof === "unreachable" && row.checkEnded !== true)
    ? CHECKING
    : NOT_CHECKED;
};

/**
 * One explanation for all the accounts of the row that nothing here can check: using a key shows
 * that it works where its service says so, and nothing does anywhere else.
 */
export const uncheckedLine = (suite: SuiteRow): string | null => {
  const unchecked =
    vouched(suite) &&
    suite.accounts.some(
      (row) =>
        !row.needsPerson && (row.proof === undefined || row.proof === "none")
    );
  if (!unchecked) {
    return null;
  }
  return suite.shownByUse === true
    ? `It shows as connected once ${suite.name} has answered.`
    : "Nothing here can check this account yet.";
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const JUST_NOW = "just now";

const counted = (count: number, unit: string): string =>
  `${count} ${unit}${count === 1 ? "" : "s"} ago`;

/** How long ago a time was, as a person says it; from a week on, its day. */
export const agoOf = (at: string, now: number): string => {
  const passed = now - Date.parse(at);
  if (passed < MINUTE) {
    return JUST_NOW;
  }
  if (passed < HOUR) {
    return counted(Math.floor(passed / MINUTE), "minute");
  }
  if (passed < DAY) {
    return counted(Math.floor(passed / HOUR), "hour");
  }
  return passed < 7 * DAY
    ? counted(Math.floor(passed / DAY), "day")
    : `on ${dayOf(at, new Date(now))}`;
};

/**
 * How old a worker's last word on an account may be before its row says it couldn't be checked. A
 * worker says how an account is every hour, or as often as it is set to, two and a half hours apart
 * at most (messages-bridges' settings), and nothing while its network does not answer.
 */
const REPORT_STANDS_MS = 3 * HOUR;

/** Whether a worker has gone quiet about an account it once reported on. */
export const reportIsOld = (at: string | undefined, now: number): boolean =>
  at !== undefined && now - Date.parse(at) > REPORT_STANDS_MS;

/** When something was last checked, and whether the check just made got no answer. */
export const checkedWords = (
  at: string | undefined,
  now: number,
  missed: boolean
): string | undefined => {
  const ago = at === undefined ? undefined : agoOf(at, now);
  if (!missed) {
    return ago === undefined ? undefined : `Checked ${ago}`;
  }
  // Two "just now" in one line would say both that it was checked and that it wasn't.
  return ago === undefined || ago === JUST_NOW
    ? "Couldn't check just now. We'll try again."
    : `Couldn't check just now. Last checked ${ago}.`;
};

/**
 * Whether the person can have an account checked now: one that needs nobody and that something can
 * check. A key only its own part of the server uses is checked by connect's schedule alone.
 */
export const canCheckNow = (suite: SuiteRow, row: AccountRow): boolean =>
  !row.needsPerson &&
  row.unconfirmed === undefined &&
  row.openSignIn === undefined &&
  row.renewalBlocked !== true &&
  row.proof !== undefined &&
  row.proof !== "none" &&
  row.proof !== "checking" &&
  suite.readBy === undefined &&
  !cantCheck(suite, row);

/**
 * What an account nothing has shown to work yet says: only that, whatever its service answered, since
 * the person can do nothing about it, and whether iii goes on asking.
 */
const unconfirmedLine = (suite: SuiteRow, row: AccountRow): string => {
  if (row.checkEnded !== true) {
    return `${suite.name} hasn't confirmed this account yet. iii keeps trying.`;
  }
  const line = `${suite.name} hasn't confirmed this account.`;
  return canCheckNow(suite, row) ? `${line} Check it now.` : line;
};

/** When an account was last checked, in one line under it; none while its badge says it all. */
export const checkLine = (
  suite: SuiteRow,
  row: AccountRow,
  now: number
): string | undefined => {
  if (
    row.needsPerson ||
    row.unconfirmed !== undefined ||
    waits(row) ||
    cantCheck(suite, row)
  ) {
    return undefined;
  }
  // What stops its checks is said under it (noteOf), so this line has only since when.
  if (row.trouble === "saved_unreadable") {
    const ago = row.seenAt === undefined ? JUST_NOW : agoOf(row.seenAt, now);
    // "Just now" beside "it can't check it" would read as a contradiction.
    return ago === JUST_NOW ? undefined : `Last checked ${ago}.`;
  }
  if (failsUntilFixed(row)) {
    return row.seenAt === undefined
      ? undefined
      : `Last worked ${agoOf(row.seenAt, now)}.`;
  }
  if (row.proof === "unreachable" && row.provedAt === undefined) {
    return row.trouble === undefined ? unconfirmedLine(suite, row) : undefined;
  }
  return row.proof === "proved" || row.proof === "unreachable"
    ? checkedWords(row.seenAt, now, row.proof === "unreachable")
    : undefined;
};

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
        appSetup:
          suite.clients?.[0] !== undefined || suite.newApp !== undefined,
        appSetupOn: suite.appSetupOn,
        checkNow: canCheckNow(suite, row),
        signInAgain: row.settling === true || canReconnect(suite, row),
      });
  // One that needs the person but can't be signed in yet says why it can't, too.
  return waiting !== undefined && words !== undefined && row.needsPerson
    ? `${words} ${waiting}`
    : (waiting ?? words);
};

/** An account's status: connected only by a real call to its service that went through. */
export const accountLook = (suite: SuiteRow, row: AccountRow): Look | null => {
  const declared = declaredAccountLook(suite, row);
  if (declared !== undefined) {
    return declared;
  }
  if (waits(row)) {
    return WAITING;
  }
  if (row.unconfirmed !== undefined) {
    return NOT_CONFIRMED;
  }
  if (row.needsPerson) {
    return row.siteBlocked === true ? NEEDS_ATTENTION : NEEDS_SIGN_IN;
  }
  if (lacksInput(row)) {
    return NEEDS_ATTENTION;
  }
  const look = proofLook(row);
  // One nothing can check has no state of its own: the line of its service says so (uncheckedLine).
  return look === NOT_CHECKED &&
    row.checkEnded !== true &&
    row.trouble === undefined
    ? null
    : look;
};

/**
 * An account that works and whose credential is in use: not one whose copy waits on another key,
 * or is not confirmed to hold it, nor one its service cannot use until the person gives an input.
 */
const inUse = (row: AccountRow): boolean =>
  !row.needsPerson &&
  row.reviewUnknown !== true &&
  row.deliveryPending !== true &&
  !failsUntilFixed(row) &&
  !lacksInput(row) &&
  !waitsOnPage(row);

/**
 * The suite's accounts in use. Where the copy of its only service follows the default account, that
 * one alone says whether the server has a sign-in: another that still works gives it nothing.
 */
const accountsInUse = (suite: SuiteRow): readonly AccountRow[] => {
  const follows =
    suite.services.length === 1 && suite.declared?.oneCopy === true;
  const chosen = follows
    ? suite.accounts.find((row) => row.isDefault)
    : undefined;
  return chosen !== undefined && !inUse(chosen)
    ? []
    : suite.accounts.filter(inUse);
};

/** Whether an account of the suite works now, as connect can vouch for it. */
const works = (suite: SuiteRow): boolean =>
  vouched(suite) && accountsInUse(suite).some(proven);

/**
 * A suite's status: Connected while any account works, even when new sign-ins wait for an app;
 * otherwise what it waits for.
 */
export const suiteLook = (suite: SuiteRow): Look => {
  if (suite.notYet !== undefined) {
    return { label: "Not connectable yet", status: "disconnected" };
  }
  // A failed check on a declared row still says Needs sign-in, below.
  const declared = declaredLook(suite, accountsInUse(suite));
  if (declared !== undefined) {
    return declared;
  }
  if (works(suite)) {
    return { status: "connected" };
  }
  if (suite.accounts.some(waits)) {
    return WAITING;
  }
  // Nothing waits on the person, and nothing has shown yet that an account works: the first of them
  // says where that stands.
  const waiting = accountsInUse(suite);
  const [first] = waiting;
  if (first !== undefined && waiting.length === suite.accounts.length) {
    return (
      waiting.map(proofLook).find((look) => look === CHECKING) ?? NOT_CHECKED
    );
  }
  if (
    suite.accounts.length > 0 &&
    suite.accounts.every((row) => row.unconfirmed !== undefined)
  ) {
    return NOT_CONFIRMED;
  }
  if (suite.accounts.length > 0) {
    if (
      suite.accounts.some((row) => !row.needsPerson && failsUntilFixed(row))
    ) {
      return FAILED;
    }
    return suite.accounts.some(
      (row) => row.siteBlocked === true || (!row.needsPerson && lacksInput(row))
    )
      ? NEEDS_ATTENTION
      : NEEDS_SIGN_IN;
  }
  if (suite.otherWays?.some(done) === true) {
    return { label: "Connected another way", status: "connected" };
  }
  return { status: "disconnected" };
};

/**
 * Where an account's Reconnect is: on its row while it needs the person (a sign-in, or a key kept
 * elsewhere to replace), else in its menu; nowhere while a web sign-in cannot start. A key's
 * account is never offered a sign-in, which connect refuses for every key service: it opens the
 * key form instead, Reconnect on its row while it needs the person and Replace key in its menu
 * while it works.
 */
export interface ReconnectPlace {
  /** A sign-in's Reconnect on the row. */
  readonly onRow: boolean;
  /** A sign-in's Reconnect in the account's menu. */
  readonly inMenu: boolean;
  /** A key's account that needs the person: Reconnect on its row is pasting its key again. */
  readonly byKey: boolean;
  /** A key's account that works: Replace key in its menu, the only way to change its key. */
  readonly replaceKey: boolean;
}

export const reconnectPlace = (
  suite: SuiteRow,
  row: AccountRow
): ReconnectPlace => {
  const canStart = canReconnect(suite, row);
  // An account waiting on the person's allow wants the Allow page, not a sign-in.
  // Nor does one whose app lacks its secret, which a sign-in would fail for too.
  const wanted =
    row.needsPerson ||
    waitsOnSignIn(row) ||
    (row.proof === "refused" && row.trouble !== "app_secret_missing");
  const byKeyHere = canStart && suite.keyHere !== undefined;
  const signsIn = canStart && suite.keyHere === undefined;
  return {
    byKey: byKeyHere && wanted,
    inMenu: signsIn && !wanted,
    onRow: signsIn && wanted,
    replaceKey: byKeyHere && !wanted && row.review === undefined,
  };
};

/**
 * Whether a suite needs the person: an account to sign in again, or an input asked for now; a declared row by where it stands (declaredStanding).
 */
export const needsAttention = (suite: SuiteRow): boolean => {
  const standing = declaredStanding(suite);
  if (standing !== undefined) {
    return standing === "attention";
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
          // It works, but only until its sign-in has to be renewed.
          row.trouble === "app_secret_missing" ||
          row.inputs.some(wantedNow)
      ))
  );
};

/**
 * Whether a suite is done: an account works; a declared row's key Kept or Connected. A suite
 * whose accounts nothing has proved yet is not done, nor needs the person: it is under All alone,
 * and the Services line does not count it connected, until its service has answered.
 */
export const done = (suite: SuiteRow): boolean => {
  const standing = declaredStanding(suite);
  return standing === undefined ? works(suite) : standing === "done";
};

/** Whether a suite is the person's to start: nothing connected yet, and they can. */
const available = (suite: SuiteRow): boolean => {
  const standing = declaredStanding(suite);
  return standing === undefined
    ? suite.accounts.length === 0 && suite.notYet === undefined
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

/** The suite already lists every service. Repeat them only where accounts differ in coverage. */
export const servicesOn = (
  suite: SuiteRow,
  row: AccountRow
): readonly { readonly id: string; readonly name: string }[] =>
  // Where the person chose them, each account always says which it was granted.
  suite.choices === undefined &&
  suite.accounts.every((account) => account.on.length === suite.services.length)
    ? []
    : suite.services.filter((service) => row.on.includes(service.name));

/** A worker as a person reads it: its service's name when it is a service, else its own name. */
export const workerName = (worker: string): string => logoOf(worker).title;
