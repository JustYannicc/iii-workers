// How a row looks, from what suitesOf hands the page: the status a suite's or an account's row
// shows, which tab a suite is under, and a worker's name as a person reads it. Plain data, so its
// tests need no browser; nothing here decides what connect does.
import type { ConnectionStatus } from "console-blocks/blocks/settings";
import { serviceOf } from "service-logos";

import {
  declaredAccountLook,
  declaredLook,
  declaredStanding,
  vouched,
  waitsOnPage,
} from "./declared.ts";
import type { AccountRow, SuiteRow } from "./suites.ts";

/** Quiet text under a row: what it needs next, where a thing comes from. */
export const QUIET = "text-muted-foreground text-sm text-pretty";

/** A row's status, with the words shown in place of the status's own when it has them. */
export interface Look {
  readonly status: ConnectionStatus;
  readonly label?: string;
}

const NEEDS_SIGN_IN: Look = { label: "Needs sign-in", status: "error" };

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

/**
 * How an account is titled on its row: the name the person gave it, with who it is at the service
 * under it; until it has one, who it is at the service.
 */
export const accountTitle = (
  row: AccountRow
): { readonly title: string; readonly who?: string } =>
  row.named && row.account !== row.who
    ? { title: row.account, who: row.who }
    : { title: row.who };

export const accountAt = (suite: SuiteRow, row: AccountRow): string =>
  `${accountTitle(row).title} at ${suite.name}`;

export const removalWords = (suite: SuiteRow): string => {
  if (suite.takes === "key" || suite.declared !== undefined) {
    return `This deletes the account and its saved key here. The key stays valid at ${suite.name} until you revoke it there.`;
  }
  if (suite.takes === "web") {
    return "This removes the account and signs you out here.";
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
  row.named
    ? { initial: row.account, placeholder: "work" }
    : { initial: "", placeholder: row.who };

/** An account's status: never connected on a declared row connect cannot vouch for. */
export const accountLook = (suite: SuiteRow, row: AccountRow): Look =>
  declaredAccountLook(suite, row) ??
  (row.needsPerson ? NEEDS_SIGN_IN : { status: "connected" });

/** Whether an account of the suite works now, as connect can vouch for it. */
/** An account that works and whose credential is in use: not one whose copy waits on another key. */
const inUse = (row: AccountRow): boolean =>
  !row.needsPerson && !waitsOnPage(row);

const works = (suite: SuiteRow): boolean =>
  vouched(suite) && suite.accounts.some(inUse);

/**
 * A suite's status: Connected while any account works, even when new sign-ins wait for an app;
 * otherwise what it waits for.
 */
export const suiteLook = (suite: SuiteRow): Look => {
  if (suite.notYet !== undefined) {
    return { label: "Not connectable yet", status: "disconnected" };
  }
  // A failed check on a declared row still says Needs sign-in, below.
  const declared = declaredLook(suite, suite.accounts.filter(inUse));
  if (declared !== undefined) {
    return declared;
  }
  if (works(suite)) {
    return { status: "connected" };
  }
  if (suite.accounts.length > 0) {
    return NEEDS_SIGN_IN;
  }
  if (suite.needsApp !== undefined) {
    return { label: "Needs an app", status: "error" };
  }
  if (suite.otherWays?.some(done) === true) {
    return { label: "Connected another way", status: "connected" };
  }
  return { status: "disconnected" };
};

/**
 * Where an account's Reconnect is: on its row while it needs the person (a sign-in, or a key kept
 * elsewhere to replace), else in its menu; nowhere while a web sign-in cannot start. A key's
 * account is never offered a sign-in, which connect refuses for every key service: its row opens
 * the key form instead, Reconnect while it needs the person and Replace key while it works.
 */
export interface ReconnectPlace {
  /** A sign-in's Reconnect on the row. */
  readonly onRow: boolean;
  /** A sign-in's Reconnect in the account's menu. */
  readonly inMenu: boolean;
  /** A key's account that needs the person: Reconnect on its row is pasting its key again. */
  readonly byKey: boolean;
  /** A key's account that works: Replace key on its row, the only way to change its key. */
  readonly replaceKey: boolean;
}

export const reconnectPlace = (
  suite: SuiteRow,
  row: AccountRow
): ReconnectPlace => {
  // A held declared row offers nothing: its entry is not one connect can keep current. Nor does
  // one whose copy's name holds a key connect may not read (Already kept): connect refuses every
  // key pasted for it until whoever runs the server removes that key, and a sign-in, which would
  // connect the account, writes no copy over it.
  const canStart =
    suite.cannotStart === undefined &&
    suite.declared?.held !== true &&
    suite.declared?.keptUnreadable !== true;
  const wanted = row.needsPerson || waitsOnPage(row);
  const byKeyHere = canStart && suite.keyHere !== undefined;
  const signsIn = canStart && suite.keyHere === undefined;
  return {
    byKey: byKeyHere && wanted,
    inMenu: signsIn && !wanted,
    onRow: signsIn && wanted,
    replaceKey: byKeyHere && !wanted,
  };
};

/**
 * Whether a suite needs the person: an app to give, or an account to sign in again; a declared
 * row by where it stands (declaredStanding).
 */
export const needsAttention = (suite: SuiteRow): boolean => {
  const standing = declaredStanding(suite);
  if (standing !== undefined) {
    return standing === "attention";
  }
  return (
    suite.notYet === undefined &&
    (suite.needsApp !== undefined ||
      suite.accounts.some((row) => row.needsPerson || waitsOnPage(row)))
  );
};

/** Whether a suite is done: an account works; a declared row's key Kept, Given or Connected. */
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

/** Where a suite sorts under All: what needs the person first, what cannot be connected last. */
const rank = (suite: SuiteRow): number => {
  if (anyNeedsAttention(suite)) {
    return 0;
  }
  return suite.notYet === undefined ? 1 : 2;
};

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
  // toSorted is stable: within a rank the suites keep suitesOf's order, by name.
  return suites.toSorted((a, b) => rank(a) - rank(b));
};

/** The suite's services an account has on, matched by the names suitesOf gives for them. */
export const servicesOn = (
  suite: SuiteRow,
  row: AccountRow
): readonly { readonly id: string; readonly name: string }[] =>
  suite.services.filter((service) => row.on.includes(service.name));

/** A worker as a person reads it: its service's name when it is a service, else its own name. */
export const workerName = (worker: string): string =>
  serviceOf(worker)?.title ?? worker;
