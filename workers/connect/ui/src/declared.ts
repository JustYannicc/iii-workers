// What a declared service's row says: a service whoever runs the engine declared for a worker that
// does not register with connect. No sentence names a worker or where a key is kept. Plain data, so
// its tests need no browser.
import { logoOf } from "service-logos";

import { failsUntilFixed, lacksInput, proven } from "./suites.ts";
import type { AccountRow, DeclaredRow, SuiteRow } from "./suites.ts";

/** The person's words for a key already kept where a declared copy goes. */
export const KEPT_ELSEWHERE = "A key for this is already kept on this server.";

/** Of a key given once: it is there, and only what uses it finds out whether it works. */
export const UNCHECKED =
  "iii can't check it. Whether it works shows when it's used.";

/** The person's words for a key kept there that connect may not read, with what has to happen. */
export const KEPT_UNREADABLE =
  "A key for this is already kept on this server, and this page can't replace it. Remove it on the server first, then connect it here.";

/** The person's words for it, with what to do. */
const unlikeLine = (name: string): string =>
  `The key kept here doesn't look like a key for ${name}. Paste it again.`;

/** What a row says when the store could not say what is kept where its copy goes. */
export const KEPT_UNKNOWN =
  "This page couldn't check whether a key for this is already kept on this server. A paste is tried as usual; look again in a moment.";

/** A day as a person reads it: 19 December, with its year when that is not this one's. */
export const dayOf = (at: string, now: Date = new Date()): string => {
  const day = new Date(at);
  return day.toLocaleDateString(
    "en-GB",
    day.getFullYear() === now.getFullYear()
      ? { day: "numeric", month: "long" }
      : { day: "numeric", month: "long", year: "numeric" }
  );
};

/** Whether connect may say a declared row's accounts are connected: its worker runs and reads the copy. */
export const vouched = (suite: SuiteRow): boolean =>
  suite.declared === undefined ||
  (suite.declared.held !== true &&
    suite.declared.owner === "running" &&
    suite.declared.kind === "key" &&
    suite.declared.readers !== "none");

/**
 * The default account, where the copy of the suite's only service follows it: that one alone says
 * whether the server has a sign-in.
 */
export const followedAccount = (suite: SuiteRow): AccountRow | undefined =>
  suite.services.length === 1 && suite.declared?.oneCopy === true
    ? suite.accounts.find((row) => row.isDefault)
    : undefined;

/**
 * Whether a declared account waits on a sign-in or key on this page: its copy waits on a key kept
 * elsewhere, or it was signed in somewhere other than this page.
 */
export const waitsOnSignIn = (row: AccountRow): boolean =>
  row.keptElsewhere === true || row.signInAgain === true;

/**
 * Whether a declared account's credential is not in use until somebody acts: a sign-in or key on
 * this page, the person's allow on the Allow page, or whoever can remove a key kept in its place or
 * put right what uses it.
 */
export const waitsOnPage = (row: AccountRow): boolean =>
  waitsOnSignIn(row) ||
  row.review !== undefined ||
  row.copyBlocked !== undefined ||
  row.notUsedBy !== undefined;

/**
 * Whether a key given once is there: given on this page, which has a day, or stored where it goes
 * by anyone else, which has none. Connect read that one, but never takes it for its own.
 */
const isGiven = (declared: DeclaredRow): boolean =>
  declared.givenAt !== undefined ||
  (declared.keptElsewhere && declared.keptUnlike !== true);

/**
 * Where a row stands for the person: nothing left to do, needs them, theirs to start, or given with
 * nothing to show that it works. The last is under All alone.
 */
export type Standing = "done" | "attention" | "available" | "unchecked";

/** Whether nothing can tell now how an account of a declared service is: its row says why. */
export const cantCheck = (suite: SuiteRow, row: AccountRow): boolean =>
  suite.declared !== undefined &&
  !row.needsPerson &&
  (suite.declared.held === true ||
    suite.declared.owner !== "running" ||
    row.reviewUnknown === true);

/**
 * Whether an account waits for its services' APIs to be switched on. Not one that needs a sign-in
 * first, nor one nothing the person does helps while its service or this server is so.
 */
export const waitsForApis = (suite: SuiteRow, row: AccountRow): boolean =>
  row.apisOff !== undefined &&
  !row.needsPerson &&
  row.siteBlocked !== true &&
  (suite.notYet === undefined || proven(row)) &&
  !cantCheck(suite, row);

/** Whether nothing can check an account, and nothing is known against it. */
const isUncheckable = (
  { notYet }: SuiteRow,
  { proof = "none", trouble }: AccountRow
): boolean => proof === "none" && trouble === undefined && notYet === undefined;

/** Whether an account isn't used since a copy of its own isn't there, by all else that is known of it. */
export const lacksCopy = (suite: SuiteRow, row: AccountRow): boolean =>
  row.copyMissing === true &&
  (proven(row) || isUncheckable(suite, row)) &&
  !cantCheck(suite, row);

/** What its row says then, where nothing else is wrong. */
export const missingLine = (suite: SuiteRow): string =>
  `iii couldn't hand this account on to ${suite.name} yet. It keeps trying.`;

/**
 * Where a declared row stands, by whether it still needs the person and never by its badge: Kept
 * and Connected are done; a key given once is unchecked; a sign-in or a key it waits on, or a held
 * row, needs them; nothing kept yet is theirs to start. A row whose worker is stopped, or not known to run, stands where its
 * key does: that comes back by itself, with nothing for the person to do. A held row does not: the
 * server's setup needs looking at, and whoever runs the server is the person on this page.
 */
export const declaredStanding = (suite: SuiteRow): Standing | undefined => {
  const { declared } = suite;
  if (declared === undefined) {
    return undefined;
  }
  if (
    declared.held === true ||
    declared.keptUnreadable === true ||
    declared.keptUnlike === true ||
    (suite.needsApp !== undefined && suite.accounts.length > 0) ||
    suite.accounts.some(
      (row) =>
        row.needsPerson ||
        lacksInput(row) ||
        failsUntilFixed(row) ||
        waitsOnPage(row) ||
        waitsForApis(suite, row) ||
        row.deliveryPending === true ||
        lacksCopy(suite, row)
    )
  ) {
    return "attention";
  }
  if (declared.kind === "one_time") {
    return isGiven(declared) ? "unchecked" : "available";
  }
  if (suite.accounts.length === 0) {
    return "available";
  }
  // One connect vouches for is done once its service answered, as any other row; until then it is
  // under All alone.
  const followed = followedAccount(suite);
  const isKnown = (followed === undefined ? suite.accounts : [followed]).some(
    (row) => proven(row) && row.useChecking !== true
  );
  return vouched(suite) && !isKnown ? undefined : "done";
};

/**
 * Whether connect refuses every key and sign-in for a declared row, or for this account of it: its
 * entry is not one it can keep current, or a key it does not replace is kept where the copy goes.
 */
export const takesNoKey = ({ declared }: SuiteRow, row?: AccountRow): boolean =>
  declared?.held === true ||
  declared?.keptUnreadable === true ||
  row?.keptUnreadable === true;

/**
 * Whether an account can be signed in again, or given a key, on its row now. A held declared row
 * offers nothing: its entry is not one connect can keep current. Nor does one whose copy's name
 * holds a key connect may not read (Already kept): connect refuses every key pasted for it until
 * whoever runs the server removes that key, and a sign-in, which would connect the account,
 * writes no copy over it.
 */
export const canReconnect = (suite: SuiteRow, row: AccountRow): boolean =>
  row.again !== undefined &&
  suite.notYet === undefined &&
  row.siteBlocked !== true &&
  row.renewalBlocked !== true &&
  suite.cannotStart === undefined &&
  !takesNoKey(suite, row);

/** What a chosen default waits for: only what its row offers is said to be the person's to do. */
const pendingLine = (suite: SuiteRow, row: AccountRow): string => {
  const reconnects = canReconnect(suite, row);
  if (row.needsPerson) {
    return reconnects
      ? "Sign in again to use this account. Until then, an earlier sign-in may still be in use."
      : "This account can't be signed in again here right now. Until it is, an earlier sign-in may still be in use.";
  }
  const needs = row.switchNeeds ?? [];
  if (suite.keyHere !== undefined && reconnects && needs.length > 0) {
    return `Paste this account's key again to turn on ${needs.join(" or ")} for it and finish the switch. If that doesn't change this, whoever runs this server needs to look at it.`;
  }
  const offered = needs.filter((name) =>
    row.turnOn.some((each) => each.name === name)
  );
  return offered.length > 0
    ? `Turn on ${offered.join(" or ")} under What it may do in its menu to finish the switch. A previous account may still be in use.`
    : "Your default is saved, but we couldn't confirm this account is active. A previous account may still be in use. We'll try again at the next check. If this doesn't change, whoever runs this server needs to look at it.";
};

const NAMES = new Intl.ListFormat("en-GB", {
  style: "long",
  type: "conjunction",
});

/**
 * What one switch says of the Allows it ends, after what it said of their services: by name once it
 * named others too.
 */
const allowsLine = (
  ended: readonly string[],
  saidAllow: boolean,
  saidOthers: boolean
): string => {
  if (saidOthers) {
    return `Switching back needs a new Allow for ${NAMES.format(ended)}.`;
  }
  if (ended.length > 1) {
    return "Switching back needs a new Allow for each.";
  }
  return saidAllow
    ? "Switching back needs a new Allow too."
    : "Switching back needs a new Allow.";
};

/**
 * What stops working once an account becomes the default, by service: copies kept only on the
 * person's Allow for another account, which end with the switch, and those of services the account
 * has not turned on; and what may stop, since it stays with the account before and is renewed no
 * more. None when nothing stops. A row of one service names itself.
 */
export const lostBySwitch = (
  suite: SuiteRow,
  { needsPerson, switchStops }: AccountRow
): string | undefined => {
  if (switchStops === undefined) {
    return undefined;
  }
  const {
    allowsEnded,
    fromElsewhere,
    notOn,
    notOnYetKept,
    untilAllowed,
    untilSignedIn,
  } = switchStops;
  const signInFirst = needsPerson || fromElsewhere === true;
  const said = (names: readonly string[]) =>
    suite.services.length === 1 ? suite.name : NAMES.format(names);
  const lines: string[] = [];
  if (untilAllowed.length > 0) {
    const [stop, it] =
      untilAllowed.length === 1 ? ["stops", "it"] : ["stop", "them"];
    const until = signInFirst
      ? `you sign in to this account again${fromElsewhere === true ? " on this page" : ""}, then review and allow ${it}`
      : `you review and allow ${it} for this account`;
    lines.push(
      `${said(untilAllowed)} ${stop} working on this server at once, until ${until}.`
    );
  }
  if (untilSignedIn.length > 0) {
    const why =
      fromElsewhere === true
        ? "This account was connected somewhere other than this page. Sign it in again here first."
        : "This account needs a sign-in first.";
    lines.push(
      untilAllowed.length > 0
        ? `${said(untilSignedIn)} can stop working too until you have signed in.`
        : `${why} Until then ${said(untilSignedIn)} can stop working on this server.`
    );
  }
  if (notOn.length > 0) {
    const [are, they] =
      notOn.length === 1 ? ["isn't", "it stops"] : ["aren't", "they stop"];
    lines.push(
      `${said(notOn)} ${are} turned on for this account, so ${they} working on this server.`
    );
  }
  if (notOnYetKept.length > 0) {
    lines.push(
      `${said(notOnYetKept)} ${notOnYetKept.length === 1 ? "isn't" : "aren't"} turned on for this account and can stop working on this server.`
    );
  }
  if (allowsEnded.length > 0) {
    const named = [untilAllowed, untilSignedIn, notOn, notOnYetKept].flat();
    lines.push(
      allowsLine(
        allowsEnded,
        untilAllowed.length > 0,
        named.length > allowsEnded.length
      )
    );
  }
  return lines.length === 0 ? undefined : lines.join(" ");
};

/**
 * What is said of an account that works at its service while what it is for doesn't use it. While its
 * service can't be checked, only what was found before can be.
 */
const unusedLine = (
  suite: SuiteRow,
  { proof }: AccountRow,
  by: string
): string => {
  const [given, again] =
    suite.keyHere === undefined
      ? ["sign-in", "Signing in again"]
      : ["key", "Another key"];
  if (proof === "unreachable") {
    return `iii's ${logoOf(by).title} didn't use this ${given} when it was last checked, and ${suite.name} couldn't be checked just now.`;
  }
  return `${suite.name} accepts this ${given}, but iii's ${logoOf(by).title} doesn't use it. ${again} won't change that: whoever runs this server needs to correct its setup.`;
};

/** Why an account is not in use yet, and what happens next. */
export const declaredAccountLine = (
  suite: SuiteRow,
  row: AccountRow
): string | undefined => {
  if (suite.declared === undefined) {
    return undefined;
  }
  if (row.keptElsewhere === true) {
    return canReconnect(suite, row)
      ? `Another ${suite.name} key for this account is already on this server. Sign in again to replace it.`
      : `Another ${suite.name} key for this account is already on this server, and this account can't be signed in again here right now.`;
  }
  if (row.signInAgain === true) {
    return `This ${suite.name} account was connected somewhere other than this page. Sign it in again here before it can be used.`;
  }
  if (row.reviewUnknown === true) {
    return "Your previous approval couldn’t be checked. This account may still be in use. Try again later.";
  }
  if (row.review !== undefined) {
    return row.review.url === undefined
      ? `Nothing uses this ${suite.name} account until you allow it, and allowing it is possible only from the tailnet. This server has no tailnet address set.`
      : `Nothing uses this ${suite.name} account until you allow it. The page that opens shows who would get it.`;
  }
  if (row.copyBlocked !== undefined) {
    return `A key for ${row.copyBlocked} is already kept on this server, and this page can't replace it. Whoever runs this server needs to remove it first.`;
  }
  if (row.deliveryPending === true) {
    return pendingLine(suite, row);
  }
  return row.notUsedBy === undefined
    ? undefined
    : unusedLine(suite, row, row.notUsedBy);
};

const PASTE_AGAIN = "Paste the key again.";

/** A sentence that ends by saying to paste the key again. */
const PASTE_AGAIN_END = /paste the key again\.?\s*$/iu;

/** What stops a declared row being checked, said of what is stopped and never of the row. */
// The badge says Can't check already: the sentence says why, once.
const OWNER_STOPPED =
  "The part of the server that uses this isn't running right now. This comes back by itself once it runs.";
const OWNER_UNKNOWN =
  "The server didn't say whether the part that uses this is running. Look again in a moment.";

/** What a copy nothing in iii reads is for, without naming where it is kept. */
const KEPT_FOR_SETUP =
  "Kept for the server's own setup to use; nothing on this page uses it.";

/**
 * A key's refusal with what to do next, said once: a refusal that already says to paste the key
 * again is left as it is.
 */
export const withPasteAgain = (problem: string): string =>
  PASTE_AGAIN_END.test(problem) ? problem : `${problem} ${PASTE_AGAIN}`;

/**
 * A write's failure with what to do next after why, said once: a failure that already says to
 * paste the key again is left as it is.
 */
export const withNext = (message: string, next?: string): string =>
  next === undefined || message.endsWith(next) || PASTE_AGAIN_END.test(message)
    ? message
    : `${message} ${next}`;

/** What a declared row says under its name, one sentence each. */
export const declaredLines = (suite: SuiteRow): readonly string[] => {
  const { declared, name } = suite;
  if (declared === undefined) {
    return [];
  }
  // Its entry refused, or the file unread: nothing else of it can be vouched for.
  if (declared.held === true) {
    return [
      `${name} can't be kept current right now, and there's nothing to do for it on this page: how it is set up on the server needs a look.`,
    ];
  }
  // A key kept there that no paste here replaces: one line, whatever the worker's state.
  if (declared.keptUnreadable === true) {
    return [KEPT_UNREADABLE];
  }
  const lines: string[] = [];
  if (declared.owner === "not_running") {
    lines.push(OWNER_STOPPED);
  } else if (declared.owner === "unknown") {
    lines.push(OWNER_UNKNOWN);
  }
  if (declared.keptUnknown === true) {
    lines.push(KEPT_UNKNOWN);
  } else if (declared.keptUnlike === true) {
    lines.push(unlikeLine(name));
  } else if (declared.keptElsewhere) {
    lines.push(KEPT_ELSEWHERE);
  }
  if (declared.kind === "one_time") {
    if (declared.givenAt !== undefined) {
      lines.push(`Given to ${name} on ${dayOf(declared.givenAt)}.`);
    } else if (!declared.keptElsewhere && declared.keptUnknown !== true) {
      lines.push(`Paste the key to give it to ${name}.`);
    }
    if (isGiven(declared)) {
      lines.push(UNCHECKED);
    }
  } else if (declared.readers === "none" && suite.accounts.length > 0) {
    lines.push(KEPT_FOR_SETUP);
  }
  return lines;
};

/** The service a row's paste, or its sign-in of nobody yet, is for. */
const drawnAt = (suite: SuiteRow): string =>
  suite.keyHere?.service ?? suite.connect.input.service;

/**
 * Whether this account's copy for `service` would go where a key connect did not write is kept:
 * the account's own, or the row's one name when that is for this account. A yes for any other
 * account or service, or for an account being added beside it, would replace nothing.
 */
export const waitsOnKey = (
  suite: SuiteRow,
  account: string | undefined,
  service: string = drawnAt(suite)
): boolean => {
  const { accounts, declared } = suite;
  const own = accounts.find((row) => row.account === account);
  if (own?.keptAt?.includes(service) === true) {
    return true;
  }
  if (declared?.keptElsewhere !== true || service !== drawnAt(suite)) {
    return false;
  }
  const { copyAccount } = declared;
  if (copyAccount !== undefined) {
    // One nobody named may be that account while it is not there.
    return account === undefined
      ? !accounts.some((row) => row.account === copyAccount)
      : account === copyAccount;
  }
  return accounts.length === 0 || own?.isDefault === true;
};
