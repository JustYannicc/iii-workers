// How a declared service's row reads: a service whoever runs the engine declared for a worker that
// does not register with connect. Connect says Connected only where it can vouch for it: while the
// worker it belongs to runs, and only for a copy that worker reads. A copy nothing in iii reads is
// Kept; a key given once is Given. No sentence names a worker or where a key is kept. Plain data, so
// its tests need no browser.
import type { ConnectionStatus } from "console-blocks/blocks/settings";

import { knownWho } from "./suites.ts";
import type { AccountRow, Action, Follower, SuiteRow } from "./suites.ts";

/** A row's status, with the words shown in place of the status's own (look.ts's Look). */
interface Look {
  readonly status: ConnectionStatus;
  readonly label?: string;
}

/** Neutral, never the connected look: what connect cannot vouch for. */
const CANT_CHECK: Look = { label: "Can't check", status: "disconnected" };

/** A key kept where the copy goes that no paste here can replace: the attention look. */
const ALREADY_KEPT: Look = { label: "Already kept", status: "error" };

/** An account whose copy waits on a key kept elsewhere: the attention look, as Needs sign-in. */
const NOT_IN_USE: Look = { label: "Not in use yet", status: "error" };

/** The person's words for a key already kept where a declared copy goes. */
export const KEPT_ELSEWHERE = "A key for this is already kept on this server.";

/** The person's words for a key kept there that connect may not read, with what has to happen. */
export const KEPT_UNREADABLE =
  "A key for this is already kept on this server, and this page can't replace it. Remove it on the server first, then paste the key here.";

/** What a row says when the store could not say what is kept where its copy goes. */
export const KEPT_UNKNOWN =
  "This page couldn't check whether a key for this is already kept on this server. A paste is tried as usual; look again in a moment.";

/** What a paste over that key asks first. */
export const REPLACE_IT = `${KEPT_ELSEWHERE} Replace it?`;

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
 * Whether a declared account waits on a sign-in or key on this page: its copy waits on a key kept
 * elsewhere, or it was signed in somewhere other than this page.
 */
export const waitsOnSignIn = (row: AccountRow): boolean =>
  row.keptElsewhere === true || row.signInAgain === true;

/**
 * Whether a declared account's credential is not in use until somebody acts: a sign-in or key on
 * this page, the person's allow on the Allow page, a service to turn on, or whoever can remove a
 * key kept in its place.
 */
export const waitsOnPage = (row: AccountRow): boolean =>
  waitsOnSignIn(row) ||
  row.review !== undefined ||
  row.copyNeeds !== undefined ||
  row.copyBlocked !== undefined;

/** A declared row's status, or none for a row that is not declared or reads as any other. */
export const declaredLook = (
  suite: SuiteRow,
  working: readonly AccountRow[]
): Look | undefined => {
  const { declared } = suite;
  if (declared === undefined) {
    return undefined;
  }
  // A key kept there that no paste replaces wins over a worker stopped or unknown: it waits on
  // someone, the other comes back by itself.
  if (declared.held !== true && declared.keptUnreadable === true) {
    return ALREADY_KEPT;
  }
  if (declared.held === true || declared.owner !== "running") {
    return CANT_CHECK;
  }
  if (
    working.length === 0 &&
    suite.accounts.some((row) => row.reviewUnknown === true)
  ) {
    return CANT_CHECK;
  }
  if (
    working.length === 0 &&
    suite.accounts.some(
      (row) =>
        (waitsOnPage(row) || row.deliveryPending === true) && !row.needsPerson
    )
  ) {
    return NOT_IN_USE;
  }
  if (declared.kind === "one_time") {
    return declared.givenAt === undefined
      ? { label: "Not given yet", status: "disconnected" }
      : { label: "Given", status: "disconnected" };
  }
  if (declared.readers !== "none" || working.length === 0) {
    return undefined;
  }
  // What the key can see, when there is one account to say it of.
  const [only] = working;
  const who = only === undefined ? undefined : knownWho(only);
  return working.length === 1 && who !== undefined
    ? { label: `Kept · can see ${who}`, status: "disconnected" }
    : { label: "Kept", status: "disconnected" };
};

/** Where a row stands for the person: nothing left to do, needs them, or theirs to start. */
export type Standing = "done" | "attention" | "available";

/**
 * Where a declared row stands, by whether it still needs the person and never by its badge: Kept,
 * Given and Connected are done; a sign-in or a key it waits on, or a held row, needs them; nothing
 * kept yet is theirs to start. A row whose worker is stopped, or not known to run, stands where its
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
    suite.needsApp !== undefined ||
    suite.accounts.some(
      (row) =>
        row.needsPerson || waitsOnPage(row) || row.deliveryPending === true
    )
  ) {
    return "attention";
  }
  if (declared.kind === "one_time") {
    return declared.givenAt === undefined ? "available" : "done";
  }
  return suite.accounts.length > 0 ? "done" : "available";
};

/** A declared row's account's status, or none for one that reads as any other. */
export const declaredAccountLook = (
  suite: SuiteRow,
  row: AccountRow
): Look | undefined => {
  const { declared } = suite;
  if (declared === undefined || row.needsPerson) {
    return undefined;
  }
  if (declared.held === true || declared.owner !== "running") {
    return CANT_CHECK;
  }
  if (row.reviewUnknown === true) {
    return CANT_CHECK;
  }
  if (waitsOnPage(row) || row.deliveryPending === true) {
    return NOT_IN_USE;
  }
  return declared.readers === "none"
    ? { label: "Kept", status: "disconnected" }
    : undefined;
};

/**
 * Whether an account can be signed in again, or given a key, on its row now. A held declared row
 * offers nothing: its entry is not one connect can keep current. Nor does one whose copy's name
 * holds a key connect may not read (Already kept): connect refuses every key pasted for it until
 * whoever runs the server removes that key, and a sign-in, which would connect the account,
 * writes no copy over it. A sign-in at another service of the row (againAt) is still offered.
 */
export const canReconnect = (suite: SuiteRow, row: AccountRow): boolean =>
  row.again !== undefined &&
  suite.notYet === undefined &&
  row.siteBlocked !== true &&
  row.renewalBlocked !== true &&
  suite.cannotStart === undefined &&
  suite.declared?.held !== true &&
  (suite.declared?.keptUnreadable !== true ||
    (suite.keyHere === undefined &&
      row.again.input.service !== suite.connect.input.service));

/** What a chosen default waits for: only what its row offers is said to be the person's to do. */
const pendingLine = (suite: SuiteRow, row: AccountRow): string => {
  const reconnects = canReconnect(suite, row);
  if (row.needsPerson) {
    return reconnects
      ? "Reconnect this account to use it. Until then, an earlier sign-in may still be in use."
      : "This account can't be reconnected here right now. Until it is, an earlier sign-in may still be in use.";
  }
  const needs = row.switchNeeds ?? [];
  if (suite.keyHere !== undefined && reconnects && needs.length > 0) {
    return `Paste this account's key again to turn on ${needs.join(" or ")} for it and finish the switch. If that doesn't change this, whoever runs this server needs to look at it.`;
  }
  const offered = needs.filter((name) =>
    row.turnOn.some((each) => each.name === name)
  );
  return offered.length > 0
    ? `Turn on ${offered.join(" or ")} for this account to finish the switch. A previous account may still be in use.`
    : "Your default is saved, but we couldn't confirm this account is active. A previous account may still be in use. We'll try again at the next check. If this doesn't change, whoever runs this server needs to look at it.";
};

/** What an account has to turn on before a copy of it is kept, said only of what its row offers. */
const copyNeedsLine = (
  suite: SuiteRow,
  row: AccountRow,
  needs: readonly string[]
): string => {
  const byKey = suite.keyHere !== undefined;
  const offered = needs.filter((name) =>
    byKey
      ? canReconnect(suite, row)
      : row.turnOn.some((each) => each.name === name)
  );
  if (offered.length === 0) {
    return "Nothing this server uses can be turned on for this account here right now.";
  }
  const names = offered.join(" or ");
  return byKey
    ? `Paste this account's key again to turn on ${names} for it. Until then this server can't use ${names} with it.`
    : `Turn on ${names} for this account. Until then this server can't use ${names} with it.`;
};

const LISTED = new Intl.ListFormat("en", { type: "conjunction" });

const has = (row: AccountRow, id: string): boolean =>
  row.services?.includes(id) === true;

/** Whether an account waits for a sign-in on this page before any copy is written from it. */
const waitsForSignIn = (row: AccountRow): boolean =>
  row.needsPerson || row.signInAgain === true || row.signInFirst === true;

/** What a switch to an account does to the copies that follow the default, and what can undo it. */
interface Switch {
  /** Stops at once: a copy kept on an Allow, and one of a service that is off while others move. */
  readonly now: readonly Follower[];
  /** Stops only once another copy has moved to the account. */
  readonly later: readonly Follower[];
  /** Of those, the ones kept only on the person's Allow. */
  readonly ended: readonly Follower[];
  /** Whether this page can make a service of it work for the account, its Allow aside. */
  readonly canStart: (follower: Follower) => boolean;
}

/** Whether this page can turn a service on for an account, or has it on already. */
const canTurnOn = (
  suite: SuiteRow,
  row: AccountRow,
  { canConnect, id }: Follower
): boolean => {
  if (has(row, id)) {
    return true;
  }
  return suite.takes === "key"
    ? canConnect && canReconnect(suite, row)
    : row.turnOn.some((each) => each.service === id);
};

const switchTo = (suite: SuiteRow, row: AccountRow): Switch => {
  const before = suite.accounts.find((each) => each.isDefault);
  const follows = (suite.followsDefault ?? []).filter(({ taken }) => !taken);
  const ended = follows.filter(
    ({ id, onAllow }) =>
      onAllow === "allowed" && before !== undefined && has(before, id)
  );
  // While the default before it waits, the copies may still be any other account's.
  const holders = before?.deliveryPending === true ? suite.accounts : [before];
  const off = follows.filter(
    ({ id, onAllow }) =>
      onAllow === undefined &&
      !has(row, id) &&
      holders.some((each) => each !== undefined && has(each, id))
  );
  const waits = waitsForSignIn(row);
  const byKey = suite.takes === "key";
  // Turning one of them on is a sign-in here itself, and so is a pasted key.
  const signsIn =
    canReconnect(suite, row) ||
    (!byKey &&
      [...ended, ...off].some(
        (each) => !has(row, each.id) && canTurnOn(suite, row, each)
      ));
  const canStart = (each: Follower) =>
    canTurnOn(suite, row, each) && (!waits || signsIn);
  // Nothing moves to an account that waits for a sign-in it cannot have here.
  if (waits && !signsIn) {
    return { canStart, ended, later: [], now: ended };
  }
  const moves = follows.some(
    ({ id, onAllow }) => onAllow === undefined && has(row, id)
  );
  if (moves && !waits) {
    return { canStart, ended, later: [], now: [...ended, ...off] };
  }
  const allows = follows.some(
    (each) =>
      each.onAllow !== undefined &&
      (has(row, each.id) || (ended.includes(each) && canStart(each)))
  );
  // The paste that has to come first turns on every service that takes the key.
  const pastes =
    byKey &&
    (waits || ended.some((each) => !has(row, each.id) && canStart(each)));
  const later =
    moves || allows ? off.filter((each) => !(pastes && canStart(each))) : [];
  return { canStart, ended, later, now: ended };
};

const named = (followers: readonly Follower[]): string =>
  LISTED.format(followers.map(({ name }) => name));

/**
 * What starts the services again for `row`: every sign-in or paste before any Allow, since an
 * Allow ends when the account's key, or what its sign-in may do, changes.
 */
const startLines = (
  suite: SuiteRow,
  row: AccountRow,
  ended: readonly Follower[],
  lost: readonly Follower[],
  these: readonly Follower[]
): readonly string[] => {
  if (these.length === 0) {
    return [];
  }
  const several = these.length > 1;
  const off = these.filter(({ id }) => !has(row, id));
  const connects = off.length > 0 || waitsForSignIn(row);
  const toAllow = these.filter((each) => ended.includes(each));
  if (!connects) {
    // Named again where another one cannot start.
    const pronoun = several ? "They" : "It";
    const who = these.length === lost.length ? pronoun : named(these);
    return [
      several
        ? `${who} start again when you press Review and Allow for each of them on this account.`
        : `${who} starts again when you press Review and Allow for this account.`,
    ];
  }
  const turnOn =
    off.length === these.length
      ? `turn ${several ? "them" : "it"} on`
      : `turn on ${named(off)}`;
  const signIn = off.length > 0 ? turnOn : "reconnect it";
  const first = suite.takes === "key" ? "paste its key again" : signIn;
  const allow =
    toAllow.length > 1
      ? ", then press Review and Allow for each service it asks about"
      : ", then press Review and Allow";
  const ends = row.ownAllowed ?? [];
  return [
    `To use ${named(these)} with this account, ${first}${toAllow.length === 0 ? "" : allow}.`,
    ...(ends.length === 0
      ? []
      : [
          `That can end the Allow this account has for ${LISTED.format(ends)}, which its row then asks for again.`,
        ]),
  ];
};

/** What this server loses, and when, once an account becomes the default; none when nothing. */
export const lostBySwitch = (
  suite: SuiteRow,
  row: AccountRow
): string | undefined => {
  const { canStart, ended, later, now } = switchTo(suite, row);
  const lost = [...now, ...later];
  if (lost.length === 0) {
    return undefined;
  }
  const stuck = lost.filter((each) => !canStart(each));
  return [
    ...(now.length === 0
      ? []
      : [
          `${named(now)} ${now.length === 1 ? "stops" : "stop"} working on this server at once.`,
        ]),
    ...(later.length === 0
      ? []
      : [
          `${named(later)} ${later.length === 1 ? "stops" : "stop"} working on this server once another service has switched to this account.`,
        ]),
    ...startLines(suite, row, ended, lost, lost.filter(canStart)),
    ...(stuck.length === 0
      ? []
      : [
          `This page can't start ${named(stuck)} for this account right now. To use ${stuck.length === 1 ? "it" : "them"} again, switch back.`,
        ]),
    ...(ended.length === 0
      ? []
      : [
          ended.length === 1
            ? "Switching back needs a new Allow too."
            : "Switching back needs a new Allow for each of them too.",
        ]),
  ].join(" ");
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
      ? `Another ${suite.name} key for this account is already on this server. Reconnect to replace it.`
      : `Another ${suite.name} key for this account is already on this server, and this account can't be reconnected here right now.`;
  }
  if (row.signInAgain === true) {
    return canReconnect(suite, row)
      ? `This ${suite.name} account was connected somewhere other than this page. Sign it in again here before it can be used.`
      : `This ${suite.name} account was connected somewhere other than this page, and it can't be signed in here right now. It can't be used until it is.`;
  }
  if (row.copyBlocked !== undefined) {
    return `A key for ${row.copyBlocked} is already kept on this server, and this page can't replace it. Whoever runs this server needs to remove it first.`;
  }
  if (row.reviewUnknown === true) {
    return "Your previous approval couldn’t be checked. This account may still be in use. Try again later.";
  }
  if (row.review !== undefined) {
    return row.review.url === undefined
      ? `Nothing uses this ${suite.name} account until you allow it, and allowing it is possible only from the tailnet. This server has no tailnet address set.`
      : `Nothing uses this ${suite.name} account until you allow it. Review shows who would get it.`;
  }
  if (row.deliveryPending === true) {
    return pendingLine(suite, row);
  }
  return row.copyNeeds === undefined || row.needsPerson
    ? undefined
    : copyNeedsLine(suite, row, row.copyNeeds);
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

/**
 * Whether a declared row is held: its entry refused, or the file unread. Then nothing on the row
 * can be done by the person: no key to paste, no account to connect.
 */
export const heldDeclared = (suite: SuiteRow): boolean =>
  suite.declared?.held === true;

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
  } else if (declared.keptElsewhere) {
    lines.push(KEPT_ELSEWHERE);
  }
  if (declared.kind === "one_time") {
    lines.push(
      declared.givenAt === undefined
        ? `Paste the key to give it to ${name}.`
        : `Given to ${name} on ${dayOf(declared.givenAt)}.`
    );
  } else if (declared.readers === "none" && suite.accounts.length > 0) {
    lines.push(KEPT_FOR_SETUP);
  }
  return lines;
};

/** A key sheet's title, and its button's words. */
export interface SheetWords {
  readonly button: string;
  readonly title: string;
}

/**
 * An account's sheet names it as its row does. A first key is given once or connected.
 */
export const pasteWords = (
  suite: SuiteRow,
  target?: { readonly action: "replace" | "reconnect"; readonly title: string }
): SheetWords => {
  if (target?.action === "reconnect") {
    return {
      button: "Reconnect",
      title: `Reconnect ${target.title} at ${suite.name}`,
    };
  }
  if (target !== undefined) {
    if (suite.keyHere?.labels !== undefined) {
      return {
        button: "Replace secret",
        title: `Replace the client secret for ${target.title} at ${suite.name}`,
      };
    }
    return {
      button: "Replace key",
      title: `Replace the ${suite.name} key for ${target.title}`,
    };
  }
  return suite.declared?.kind === "one_time"
    ? {
        button:
          suite.declared.givenAt === undefined
            ? "Give the key"
            : "Give a new key",
        title: `Give ${suite.name} its key`,
      }
    : { button: `Connect ${suite.name}`, title: `Connect ${suite.name}` };
};

/** What a paste's confirm is asked as: the question, and whether the person said yes. */
export type AskReplace = (question: string) => Promise<boolean>;

/**
 * A consent connect gives for the copy of an account (connect::accounts::replace-consent): bound
 * to that copy's name, used once. Undefined when connect gave none; the row says why.
 */
export type GetConsent = (
  account: string | undefined,
  service: string
) => Promise<string | undefined>;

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

/**
 * After the person's yes, a consent for exactly this account's copy; nothing on a no, or when
 * connect gave none.
 */
const consentAfterYes = async (
  ask: AskReplace,
  consent: GetConsent,
  account: string | undefined,
  service: string
): Promise<string | undefined> =>
  (await ask(REPLACE_IT)) ? await consent(account, service) : undefined;

/**
 * Sends a pasted key: over a key kept where a declared copy goes that connect did not write, only
 * once the person said replace, with the consent connect gave for that copy's name; else as it is.
 * Nothing is sent on a no. `account` is the account the paste is for, when its row is.
 */
export const pasteKey = async <K extends object>(
  suite: SuiteRow,
  key: K,
  ask: AskReplace,
  consent: GetConsent,
  send: (key: K & { readonly replace?: string }) => Promise<void>,
  account?: string
): Promise<void> => {
  if (!waitsOnKey(suite, account)) {
    await send(key);
    return;
  }
  const given = await consentAfterYes(ask, consent, account, drawnAt(suite));
  if (given !== undefined) {
    await send({ ...key, replace: given });
  }
};

/**
 * Starts a sign-in from a declared row. Where a key connect did not write is kept where its
 * account's copy goes, a sign-in confirmed in Connections asks first and carries the consent connect gave
 * for that copy's name; nothing starts on a no. A sign-in by external link starts at once,
 * in the click (a browser blocks a tab opened later), and connect's own page asks there instead.
 */
export const startReplacing = async (
  suite: SuiteRow,
  action: Action,
  onPage: boolean,
  ask: AskReplace,
  consent: GetConsent,
  start: (action: Action) => void
): Promise<void> => {
  if (
    action.kind !== "sign-in" ||
    !waitsOnKey(suite, action.input.account, action.input.service) ||
    !onPage
  ) {
    start(action);
    return;
  }
  const { account, service } = action.input;
  const given = await consentAfterYes(ask, consent, account, service);
  if (given !== undefined) {
    start({ ...action, replace: given });
  }
};
