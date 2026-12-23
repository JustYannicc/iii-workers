// How a row looks, from what suitesOf hands the page: the status a suite's or an account's row
// shows, which tab a suite is under, and a worker's name as a person reads it. Plain data, so its
// tests need no browser; nothing here decides what connect does.
import type { ConnectionStatus } from "console-blocks/blocks/settings";
import { logoOf } from "service-logos";

import {
  canReconnect,
  declaredAccountLook,
  declaredLook,
  declaredStanding,
  vouched,
  waitsOnPage,
  waitsOnSignIn,
} from "./declared.ts";
import { knownWho, lacksInput, wantedNow } from "./suites.ts";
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
const NOT_CONFIRMED: Look = { label: "Not confirmed", status: "error" };
const NEEDS_SIGN_IN: Look = { label: "Needs sign-in", status: "error" };
const WAITING: Look = {
  label: "Waiting for you to sign in",
  status: "importing",
};

/** An account that does not work yet and whose sign-in is open. */
const waits = (row: AccountRow) =>
  row.needsPerson && row.openSignIn !== undefined;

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

const KEY_UNCHECKED: Look = {
  label: "Key saved, not checked",
  status: "disconnected",
};

/**
 * A key nobody has checked yet: saved, but nothing has shown it works. A declared row's key is read
 * by its own worker, never through a request connect sees, so it says what its declaration says.
 */
const uncheckedHere = (suite: SuiteRow, row: AccountRow): boolean =>
  row.unchecked === true && !row.needsPerson && suite.declared === undefined;

/** One explanation for all the unchecked keys on the row. */
export const uncheckedLine = (suite: SuiteRow): string | null =>
  suite.accounts.some((row) => uncheckedHere(suite, row))
    ? `${suite.name} must accept the key before it can show as connected.`
    : null;

/**
 * An account's status: never connected on a declared row connect cannot vouch for, nor for a key
 * nobody has checked.
 */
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
  if (!uncheckedHere(suite, row)) {
    return { status: "connected" };
  }
  // When every key is unchecked the suite already says so.
  return suiteLook(suite) === KEY_UNCHECKED ? null : KEY_UNCHECKED;
};

/**
 * An account that works and whose credential is in use: not one whose copy waits on another key,
 * or is not confirmed to hold it, nor one its service cannot use until the person gives an input.
 */
const inUse = (row: AccountRow): boolean =>
  !row.needsPerson &&
  row.reviewUnknown !== true &&
  row.deliveryPending !== true &&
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

/**
 * Whether an account of the suite works now, as connect can vouch for it: a key nobody has checked
 * is not yet known to.
 */
const works = (suite: SuiteRow): boolean =>
  vouched(suite) &&
  accountsInUse(suite).some((row) => !uncheckedHere(suite, row));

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
  // Keys saved and not checked, with nothing else waiting on the person: neither working nor broken.
  if (
    suite.accounts.some((row) => uncheckedHere(suite, row)) &&
    !suite.accounts.some((row) => row.needsPerson || waitsOnPage(row))
  ) {
    return KEY_UNCHECKED;
  }
  if (
    suite.accounts.length > 0 &&
    suite.accounts.every((row) => row.unconfirmed !== undefined)
  ) {
    return NOT_CONFIRMED;
  }
  if (suite.accounts.some(waits)) {
    return WAITING;
  }
  if (suite.accounts.length > 0) {
    return suite.accounts.some(
      (row) => row.siteBlocked === true || (lacksInput(row) && !row.needsPerson)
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
  const wanted = row.needsPerson || waitsOnSignIn(row);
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
          row.needsPerson || waitsOnPage(row) || row.inputs.some(wantedNow)
      ))
  );
};

/**
 * Whether a suite is done: an account works; a declared row's key Kept, Given or Connected. A suite
 * whose only keys nobody has checked is not done, nor needs the person: it is under All alone, and
 * the Services line does not count it connected, until a first use says which it is.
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
