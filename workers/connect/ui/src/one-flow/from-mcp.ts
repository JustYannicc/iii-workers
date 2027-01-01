// An MCP server's accounts as the data the one flow draws: those connect adds, and those set up on
// the console's own MCP page, which connect only signs in and out. The rules go by what a row says,
// never by which server it is.
import { isShared, withCalled } from "../called.ts";
import { NOT_FINISHED } from "../failure-words.ts";
import {
  CANT_CHECK,
  connectable,
  freeLabel,
  mcpCalled,
  refuses,
  waitingFor,
} from "../mcp-accounts.ts";
import type {
  ManualAccount,
  McpAccountRow,
  McpServiceShown,
} from "../mcp-accounts.ts";
import type { Mutable } from "../suites.ts";
import { MENU } from "./flow.ts";
import type { Happened, MenuEntry } from "./flow.ts";
import { canAsk, missedNow, provenStatus } from "./mcp-proof.ts";
import type { Account, Service } from "./service.ts";
import type { Fix, Status } from "./status.ts";
import { endedAs } from "./to-connect.ts";

const RETRY: Fix = { does: "retry" };
const REMOVE: Fix = { does: "remove" };
const SIGN_IN: Fix = { does: "sign-in" };
const error = (said: string, fix: Fix = RETRY): Status => ({
  fix,
  said,
  state: "error",
});
const CONNECTED: Status = { state: "connected" };
const CHECKING: Status = { state: "checking" };
const NEEDS_SIGN_IN: Status = {
  fix: { does: "sign-in" },
  state: "needs_sign_in",
};

type States = Readonly<Record<McpAccountRow["state"], Status>>;

const MANAGED: States = {
  config_error: error("This account can't be used right now."),
  connected: CONNECTED,
  connecting: CHECKING,
  disabled: error("This account is turned off on this server."),
  // Its sign-in never started, or stopped halfway: signing in finishes it.
  not_listed: NEEDS_SIGN_IN,
  remove_and_add: error("Remove this account, then add it again.", REMOVE),
  sign_in_again: NEEDS_SIGN_IN,
  unapproved: NEEDS_SIGN_IN,
  unavailable: error("It can't be reached right now. Try again in a moment."),
  unknown: error(CANT_CHECK),
};

const MANUAL: States = {
  ...MANAGED,
  config_error: error("Something in its settings is wrong."),
  disabled: error("It is turned off in its settings."),
  not_listed: error("It isn't set up."),
  remove_and_add: error("Its settings changed. Check them."),
  unapproved: error("Approve it in its settings before connecting."),
};

/** Whether signing an account in can start now. */
export const canSignIn = ({ notYet, row }: McpServiceShown): boolean =>
  notYet === undefined && row !== undefined && connectable(row);

/** The labels a new account cannot have. */
export const takenLabels = ({
  row,
  taken,
}: McpServiceShown): readonly string[] => [
  ...(row?.accounts ?? []).map(({ label }) => label),
  ...(taken ?? []),
];

const whyBlocked = (
  shown: McpServiceShown,
  reading: boolean
): string | undefined => {
  const { id, name, notYet, row } = shown;
  if (notYet !== undefined) {
    return notYet;
  }
  if (row === undefined) {
    return reading ? undefined : CANT_CHECK;
  }
  const waiting = waitingFor(name, row);
  if (waiting !== null) {
    return waiting;
  }
  return freeLabel(id, takenLabels(shown)) === null
    ? `No more ${name} accounts can be added here.`
    : undefined;
};

/** Whether its accounts are still to be read, where no read of the page's ever ended. */
const isUnread = (
  { notYet, row }: McpServiceShown,
  neverRead: boolean
): boolean => neverRead && row === undefined && notYet === undefined;

export const mcpServiceFrom = (
  shown: McpServiceShown,
  reading: boolean,
  neverRead = false
): Service => {
  const service: Mutable<Service> = {
    automatic: true,
    id: shown.id,
    kind: "mcp",
    name: shown.name,
    noDefault: true,
    // An account's entry names the server alone: connect takes no client for one.
    noNewApp: true,
    onlyAutomatic: true,
  };
  const blocked = whyBlocked(shown, reading);
  if (blocked !== undefined) {
    service.blocked = blocked;
  }
  if (isUnread(shown, neverRead)) {
    service.unread = true;
  }
  return service;
};

/** What stands for its accounts until they are read. */
export const unreadMcp = (
  shown: McpServiceShown,
  neverRead = false
): readonly Account[] =>
  isUnread(shown, neverRead)
    ? [
        {
          cannot: MENU,
          // No server's name has a slash.
          id: `${shown.id}/unread`,
          name: "Accounts",
          nameless: true,
          status: CHECKING,
        },
      ]
    : [];

const statusOf = (row: McpAccountRow): Status => {
  if (row.by === "conflict") {
    return error(
      "Something set up outside this page uses this account's name, so it can't be changed here."
    );
  }
  return row.removal_incomplete === undefined
    ? MANAGED[row.state]
    : error("Removing this account didn't finish. Remove it again.", REMOVE);
};

/** What cannot be done with an account now. */
const cannotFor = (
  shown: McpServiceShown,
  row: McpAccountRow,
  busy: boolean
): readonly MenuEntry[] => {
  if (row.by !== "connect") {
    return MENU;
  }
  if (busy) {
    return ["again", "remove", "rename"];
  }
  const cannot: MenuEntry[] = [];
  // Its sign-in is over for good: only Remove goes through.
  if (!canSignIn(shown) || row.state === "remove_and_add") {
    cannot.push("again");
  }
  if (shown.row?.mcp_client !== "ready") {
    cannot.push("remove");
  }
  return cannot;
};

const STILL_BUSY =
  "Something else is still going on here. Try again in a moment.";

/** Why, for each of those. An account none of them works for has no menu to say it in. */
const whyNotFor = (
  shown: McpServiceShown,
  row: McpAccountRow,
  busy: boolean
): NonNullable<Account["whyNot"]> => {
  if (busy) {
    return { again: STILL_BUSY, remove: STILL_BUSY, rename: STILL_BUSY };
  }
  return {
    again:
      row.state === "remove_and_add"
        ? "Remove this account, then add it again."
        : (whyBlocked(shown, false) ?? CANT_CHECK),
    remove: CANT_CHECK,
  };
};

/** What is under way for a server's accounts, each by its entry's full name. */
export interface UnderWay {
  /** When a check of it, asked for here, was not made. */
  readonly missed?: Readonly<Record<string, number>>;
  readonly now?: number;
  /** Whether one of its calls is on its way: the next has to wait for it. */
  readonly busy?: boolean;
  /** The console is on a stream or a shared screen. */
  readonly live?: boolean;
  /** The one whose sign-in just ended: what the list said before is not said again until it is read. */
  readonly settling?: string | undefined;
  /** The one whose sign-in is open: it waits for the person, whatever else the list says of it. */
  readonly waiting?: string | undefined;
}

const NOTHING: UnderWay = {};

/**
 * Whether Check now asks for it. Connect asks for none another put under this service, which only a
 * client from before lists here: such a row has no proof, and goes by its client's word.
 */
const checksOf = (row: McpAccountRow): boolean =>
  row.by === "connect" && row.removal_incomplete === undefined && canAsk(row);

/** A server's accounts. */
export const mcpAccountsFrom = (
  shown: McpServiceShown,
  {
    busy = false,
    live = false,
    missed = {},
    now = 0,
    settling,
    waiting,
  }: UnderWay = NOTHING
): readonly Account[] => {
  const statusNow = (row: McpAccountRow): Status => {
    const status =
      row.by !== "connect" || row.removal_incomplete !== undefined
        ? statusOf(row)
        : provenStatus(row, {
            checks: checksOf(row),
            missed: missedNow(missed[row.server], now, row),
            name: shown.name,
            plain: statusOf(row),
            refused: cannotFor(shown, row, busy).includes("again")
              ? undefined
              : SIGN_IN,
          });
    if (status.state === "connected") {
      return status;
    }
    if (row.server === waiting) {
      // One its server has not refused goes on as it is while its new sign-in is open.
      return row.state === "connected" && !refuses(row)
        ? status
        : NEEDS_SIGN_IN;
    }
    return row.server === settling ? CHECKING : status;
  };
  const rows = shown.row?.accounts ?? [];
  return rows.map((row) => {
    const called = mcpCalled(shown.name, rows, row.label, live);
    const account: Mutable<Account> = {
      id: row.server,
      name: called.tag,
      ...withCalled(called),
      cannot: cannotFor(shown, row, busy),
      whyNot: whyNotFor(shown, row, busy),
      status: statusNow(row),
    };
    if (isShared(called)) {
      account.nameless = true;
    }
    if (checksOf(row)) {
      account.checks = true;
    }
    if (row.by === "hand") {
      account.about = [
        "Set up outside this page, so it can't be changed here.",
      ];
    }
    return account;
  });
};

/** What the page knows of an MCP sign-in the dialog started. */
export interface McpStanding {
  readonly accounts: readonly Account[];
  /** The accounts when it started. */
  readonly before: ReadonlySet<string>;
  /** Whether the list has still to be read since. */
  readonly pending: boolean;
  /** Why it did not go through. */
  readonly problem: string | undefined;
  readonly service: string;
  /** The account it is for, once known. */
  readonly target: string | undefined;
  /** Whether its tab is open: connect is asked for its address, or nobody is back yet. */
  readonly waiting: boolean;
}

/** The account a started sign-in is for: the one named, or the one it left on the list. */
export const signedInto = ({
  accounts,
  before,
  target,
}: Pick<McpStanding, "accounts" | "before" | "target">): Account | undefined =>
  accounts.find(({ id }) =>
    target === undefined ? !before.has(id) : id === target
  );

export const mcpStanding = (at: McpStanding): Happened => {
  if (at.waiting) {
    return { type: "started" };
  }
  if (at.problem !== undefined) {
    return { said: at.problem, type: "refused" };
  }
  return at.pending
    ? { type: "checking" }
    : endedAs(at.service, signedInto(at));
};

const BLOCKED: Readonly<Record<NonNullable<ManualAccount["blocked"]>, string>> =
  {
    cant_check: CANT_CHECK,
    conflict: "Two connections use this name. Rename one of them.",
    guard_missing: "You can't sign in here yet.",
    unsupported: "This can't be managed here yet.",
  };

/** The row of a server set up on the console's MCP page: its one account is all it has. */
export const manualServiceFrom = (
  { id, name }: McpServiceShown,
  { added_here, host, owner, server }: ManualAccount,
  /** Whether this console can open that page from here. */
  opensSettings: boolean
): Service => {
  if (added_here === true) {
    return { id, kind: "website", name: host ?? name, noDefault: true };
  }
  const own = opensSettings
    ? "Set up on this console's MCP page. Change it in its settings."
    : `Change the settings for ${server} on this console's MCP page.`;
  return {
    blocked: owner === undefined ? own : "Another part of iii set it up.",
    id,
    kind: "website",
    name,
    noDefault: true,
  };
};

const checksByHand = (account: ManualAccount): boolean =>
  account.approved && account.owner === undefined && canAsk(account);

const byItsWorker = (said: string): Status => ({ said, state: "error" });

/** Only the worker that set it up can help such a one: there is nothing to press that would. */
const OWNED: States = {
  ...MANUAL,
  config_error: byItsWorker("Something in its settings is wrong."),
  disabled: byItsWorker("Another part of iii turned it off."),
  sign_in_again: byItsWorker(
    "Another part of iii set it up and has to sign it in."
  ),
  unavailable: byItsWorker("It can't be reached right now."),
  unapproved: byItsWorker("Another part of iii has to finish adding it."),
};

const ownedStatus = ({ approved, pending, state }: ManualAccount): Status => {
  if (pending && state !== "connected") {
    return OWNED.sign_in_again;
  }
  return approved ? OWNED[state] : OWNED.unapproved;
};

/** What its server wants once it refuses what is saved for it: nobody can sign that in here. */
const settingsSay = ({ auth }: ManualAccount): string =>
  auth === "none"
    ? "This server wants a sign-in or a key. Add it in its settings."
    : "Its saved key isn't accepted. Check it in its settings.";

const manualStatus = (account: ManualAccount, missed: boolean): Status => {
  if (account.blocked === "conflict") {
    return error(BLOCKED.conflict);
  }
  if (account.owner !== undefined) {
    return ownedStatus(account);
  }
  // An open sign-in waits for the person, whatever the server is doing meanwhile.
  if (account.pending && account.state !== "connected") {
    return NEEDS_SIGN_IN;
  }
  if (!account.approved) {
    return MANUAL.unapproved;
  }
  if (account.state === "sign_in_again" && account.auth !== "oauth") {
    return error(settingsSay(account));
  }
  return provenStatus(account, {
    checks: checksByHand(account),
    missed,
    name: account.server,
    plain: MANUAL[account.state],
    refused: account.actions.includes("sign_in") ? SIGN_IN : undefined,
  });
};

/** Why an entry of its menu is off. */
const whyNotByHand = (
  account: ManualAccount,
  entry: MenuEntry,
  busy: boolean
): string => {
  const { auth, owner, state } = account;
  if (owner !== undefined) {
    return "This is up to the part of iii that set it up.";
  }
  // Known only while it takes what it is asked without one.
  if (
    auth === "none" &&
    entry === "again" &&
    state === "connected" &&
    !refuses(account)
  ) {
    return "This server needs no sign-in.";
  }
  return busy ? STILL_BUSY : "This is up to its settings on the MCP page.";
};

const offeredStatus = (account: ManualAccount, missed: boolean): Status => {
  const status = manualStatus(account, missed);
  // A new entry can be left waiting for approval, a sign-in or a key.
  // A retry must never silently become a read of the list.
  const noAction =
    account.added_here === true &&
    ((status.fix?.does === "retry" && !account.actions.includes("reconnect")) ||
      (status.fix?.does === "sign-in" && !account.actions.includes("sign_in")));
  const { fix: _retry, ...withoutRetry } = status;
  return noAction ? withoutRetry : status;
};

export const manualAccountFrom = (
  account: ManualAccount,
  /** Whether a call of it is on its way: the next has to wait for it. */
  busy = false,
  /** Whether a check asked for just now was not made. */
  missed = false
): Account => {
  const offered: Partial<Record<MenuEntry, boolean>> = {
    // Where nobody signs in, the saved key is tried once more. Without one there is nothing to do.
    again:
      !busy &&
      account.auth !== "none" &&
      (account.actions.includes("sign_in") ||
        account.actions.includes("reconnect")),
    limits: true,
    remove:
      !busy &&
      (account.added_here === true || account.actions.includes("sign_out")),
    uses: true,
  };
  const cannot = MENU.filter((entry) => offered[entry] !== true);
  const about: string[] = [];
  if (account.blocked !== undefined && account.blocked !== "conflict") {
    about.push(BLOCKED[account.blocked]);
  }
  if (
    account.pending &&
    account.owner === undefined &&
    account.added_here !== true
  ) {
    about.push("A sign-in is open in another tab. Remove cancels it.");
  }
  return {
    ...(checksByHand(account) ? { checks: true } : undefined),
    about,
    id: account.server,
    name: account.server,
    cannot,
    whyNot: Object.fromEntries(
      cannot.map((entry) => [entry, whyNotByHand(account, entry, busy)])
    ),
    status: offeredStatus(account, missed),
  };
};

/** What the page knows of a sign-in to such a server, which reports no attempt of its own. */
export interface ManualStanding {
  readonly account: ManualAccount;
  /** Whether connect is still asked for the address its tab goes to. */
  readonly pending: boolean;
  readonly problem: string | undefined;
  /** The row's revision when it started: a sign-in that finished changes it. */
  readonly revision: string;
  /** Whether the server said since that a sign-in is open. */
  readonly seen: boolean;
  /** Whether it is open no more for so long that it did not go through. */
  readonly over: boolean;
}

export const manualStanding = ({
  account,
  over,
  pending,
  problem,
  revision,
  seen,
}: ManualStanding): Happened => {
  if (pending) {
    return { type: "started" };
  }
  if (problem !== undefined) {
    return { said: problem, type: "refused" };
  }
  if (account.pending) {
    return { type: "started" };
  }
  if (account.state === "connected" && account.revision !== revision) {
    return endedAs(account.server, manualAccountFrom(account));
  }
  // One that connects late after all is no failure.
  if (over && account.state !== "connecting") {
    return { said: NOT_FINISHED, type: "stopped" };
  }
  // Its client closes the sign-in before it has the token and has connected again with it.
  return { type: seen ? "checking" : "started" };
};
