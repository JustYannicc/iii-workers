// What the page says of an MCP server's accounts (connect::mcp-accounts::*), with no React in it:
// what each account is called, its state and the row's own, why accounts can't be connected now,
// and each refusal, all in the page's own plain words from connect's codes. What stands behind a
// code (which worker did not answer, which rule is missing) is on connect's wide events, never
// here. And opening an account's sign-in in a tab of its own, which opens inside the click so no
// popup blocker stops it, cut from this page before it goes anywhere, and closed when there is
// nowhere to go.
import type {
  mcpAccountsList,
  McpAccountRefused,
  McpAccountState,
} from "../../src/contracts.ts";
import { labelFits, labelOf } from "../../src/mcp-names.ts";
import { mcpTitles, whyNotTitle } from "../../src/mcp-titles.ts";
import { freeName, isOwnLabel } from "../../src/own-label.ts";
import { signInAddress } from "../../src/sign-in-address.ts";
import { attemptWords, SaidHere } from "./failure-words.ts";
import type { Look, Tab } from "./look.ts";
import type { Opener } from "./sign-in-tab.ts";
import { MOST_TITLE_LENGTH } from "./steps.ts";
import type { ServiceEntry } from "./suites.ts";
import type { McpWait } from "./waiting.ts";

/** One MCP server's row as connect::mcp-accounts::list answers it. */
export type McpRow = (typeof mcpAccountsList.output.Type)["services"][number];
export type McpAccountRow = McpRow["accounts"][number];
export type ManualAccount = NonNullable<
  (typeof mcpAccountsList.output.Type)["manual"]
>[number];

/**
 * The label a new account gets, chosen here since nobody is asked for one: the first free of main,
 * main-2, main-3. None when the service's name leaves no room for it.
 */
export const freeLabel = (
  service: string,
  taken: readonly string[]
): string | null => {
  const label = freeName(taken);
  return labelFits(service, label) ? label : null;
};

/** How many labels a click tries before it gives up. */
const MOST_LABELS = 8;

/**
 * The next label to try once connect refused one: the list can leave out a name set up outside
 * this page, or an account another page just added. None for any other refusal.
 */
export const nextLabel = (
  service: string,
  taken: readonly string[],
  refused: readonly string[],
  code: McpAccountRefused["code"]
): string | null =>
  (code === "set_up_by_hand" || code === "label_taken") &&
  refused.length < MOST_LABELS
    ? freeLabel(service, [...taken, ...refused])
    : null;

/** What an account is called, one the list does not hold yet included. */
export const titleOf = (
  name: string,
  accounts: readonly Pick<McpAccountRow, "label" | "title">[],
  label: string
): string => {
  const known = accounts.some((account) => account.label === label);
  return (
    mcpTitles(name, known ? accounts : [...accounts, { label }]).get(label) ??
    name
  );
};

/** The account a wait is for, as its row is titled; none when the wait does not say. */
export const waitedFor = (
  { id, name }: Pick<McpServiceShown, "id" | "name">,
  accounts: readonly McpAccountRow[],
  wait: McpWait | undefined
): string | undefined =>
  wait?.server === undefined
    ? undefined
    : titleOf(name, accounts, labelOf(wait.server, id));

/** Whether a title is the page's own for an account nobody named, which holds the service's name. */
const ownTitle = (name: string, title: string) =>
  title === name || title.startsWith(`${name} `);

/** An account and its service, for a screen reader: work at Cloudflare, or Cloudflare 2. */
export const calledAt = (name: string, title: string): string =>
  ownTitle(name, title) ? title : `${title} at ${name}`;

/** How a sign-in ended, with the account it was for unless the sentence names it already. */
export const endedWords = (key: string, name: string, title: string): string =>
  attemptWords(key, name, title === name ? undefined : title);

/** What the page says out loud once an account is connected. */
export const connectedWords = (name: string, title: string): string =>
  ownTitle(name, title)
    ? `${title} is connected.`
    : `${name}: ${title} is connected.`;

/** Why a name typed in Rename cannot be used for the account, if it cannot. */
export const whyNotMcpTitle = (
  name: string,
  accounts: readonly McpAccountRow[],
  row: McpAccountRow,
  title: string
): string | null => {
  if (title === "") {
    return "Give it a name, such as work or personal.";
  }
  if (title.length > MOST_TITLE_LENGTH) {
    return `Keep it to ${MOST_TITLE_LENGTH} characters.`;
  }
  if (title === titleOf(name, accounts, row.label)) {
    return "It has that name already.";
  }
  const problem = whyNotTitle(name, accounts, row.label, title);
  if (problem === "title_reserved") {
    return `The page itself uses names like ${title}. Pick another.`;
  }
  return problem === undefined
    ? null
    : `${name} has an account called ${title} already.`;
};

/** What Rename starts from: the name the person chose, a label they typed included. */
export const chosenTitle = ({ label, title }: McpAccountRow): string =>
  title ?? (isOwnLabel(label) ? "" : label);

export const CANT_CHECK = "Can't check this right now. Try again in a moment.";
const START_AGAIN = "The sign-in couldn't be started. Try again in a moment.";
const NEEDS_SIGN_IN: Look = { label: "Needs sign-in", status: "error" };
const NEEDS_ATTENTION: Look = { label: "Needs attention", status: "error" };
const WAITING: Look = { label: "Waiting for you", status: "importing" };
const CHECKING: Look = { label: "Checking…", status: "importing" };
const UNCHECKED: Look = { label: "Can't check", status: "disconnected" };
const NOT_YET: Look = { label: "Not connectable yet", status: "disconnected" };

const STATE_LOOKS: Readonly<Record<McpAccountState, Look>> = {
  config_error: NEEDS_ATTENTION,
  connected: { label: "Connected", status: "connected" },
  connecting: CHECKING,
  disabled: { label: "Turned off", status: "paused" },
  not_listed: NEEDS_SIGN_IN,
  remove_and_add: NEEDS_ATTENTION,
  sign_in_again: NEEDS_SIGN_IN,
  // Its sign-in never started: signing in finishes it.
  unapproved: NEEDS_SIGN_IN,
  unavailable: UNCHECKED,
  unknown: UNCHECKED,
};

/** What is under way for a row: its sign-in in another tab, or the answer after one. */
interface Now {
  readonly checking: boolean;
  readonly waiting: boolean;
}

/** An account's status beside its title: a working one first, then what is under way for it. */
export const accountLook = (row: McpAccountRow, now?: Now): Look => {
  if (row.state === "connected" && row.by !== "conflict") {
    return row.removal_incomplete === undefined
      ? STATE_LOOKS.connected
      : NEEDS_ATTENTION;
  }
  if (now?.waiting === true) {
    return WAITING;
  }
  if (now?.checking === true) {
    return CHECKING;
  }
  return row.by === "conflict" || row.removal_incomplete !== undefined
    ? NEEDS_ATTENTION
    : STATE_LOOKS[row.state];
};

const STATE_WORDS: Partial<Record<McpAccountState, string>> = {
  config_error: "This account can't be used right now.",
  disabled: "This account is turned off on this server.",
  remove_and_add: "Remove this account, then connect it again.",
  unavailable: "It can't be reached right now. Try again in a moment.",
};

/** What an account's row says under its title, when its status does not say enough. */
export const accountWords = (row: McpAccountRow): string | undefined => {
  if (row.by === "hand") {
    return "Set up outside this page, so it can't be changed here.";
  }
  if (row.by === "conflict") {
    return "Something set up outside this page uses this account's name, so it can't be changed here.";
  }
  return row.removal_incomplete === undefined
    ? STATE_WORDS[row.state]
    : "Removing this account didn't finish. Remove it again.";
};

/** The one thing an account needs of the person, whose button its row shows; the rest is in its menu. */
export const nextFor = (
  row: McpAccountRow
): "sign_in" | "remove" | undefined => {
  if (row.removal_incomplete !== undefined || row.state === "remove_and_add") {
    return "remove";
  }
  return accountLook(row) === NEEDS_SIGN_IN ? "sign_in" : undefined;
};

/** Whether signing an account in has to finish adding it first. */
export const unfinished = ({ state }: McpAccountRow): boolean =>
  state === "not_listed" || state === "unapproved";

/**
 * Whether an account's sign-in started here has finished: it is connected and was not at the
 * click. A renewal of a connected one cannot be told this way.
 */
export const finishedSignIn = (
  wait: McpWait | undefined,
  { server, state }: Pick<McpAccountRow, "server" | "state">
): boolean =>
  wait?.server === server && wait.connected === false && state === "connected";

/** Whether the page offers anything for an account: only for one connect added, without a clash. */
export const actsOn = (row: McpAccountRow): boolean => row.by === "connect";

/** Whether a service's accounts can be connected now, as far as its row says. */
export const connectable = ({ guard, mcp_client }: McpRow): boolean =>
  mcp_client === "ready" && guard === "ready";

/** Whether a service can't be connected here at all, rather than not checked just now. */
export const notHereYet = (row: McpRow | undefined): boolean =>
  row !== undefined &&
  (row.mcp_client === "unsupported" ||
    row.mcp_client === "not_managing" ||
    (row.mcp_client === "ready" && row.guard === "missing"));

/** Why accounts can't be connected now, or null when they can. */
export const waitingFor = (name: string, row: McpRow): string | null => {
  if (connectable(row)) {
    return null;
  }
  if (!notHereYet(row)) {
    return CANT_CHECK;
  }
  return row.accounts.length === 0
    ? `${name} can't be connected here yet.`
    : `New ${name} sign-ins can't start here yet.`;
};

/** States that need nobody: it works, is being checked, or can't be told or reached just now. */
const STANDS: ReadonlySet<McpAccountState> = new Set([
  "connected",
  "connecting",
  "unavailable",
  "unknown",
]);

/** Whether something of an account's is broken until somebody acts. */
const broken = (account: McpAccountRow): boolean =>
  !STANDS.has(account.state) ||
  account.by === "conflict" ||
  account.removal_incomplete !== undefined;

/** The service's one status: a working account first, then what is under way, then what it needs. */
export const serviceLook = (
  { notYet, row }: Pick<McpServiceShown, "notYet" | "row">,
  now: Now
): Look => {
  if (row?.accounts.some(({ state }) => state === "connected") === true) {
    return STATE_LOOKS.connected;
  }
  if (now.waiting) {
    return WAITING;
  }
  if (notYet !== undefined) {
    return NOT_YET;
  }
  if (now.checking) {
    return CHECKING;
  }
  if (row === undefined || row.mcp_client === "cant_check") {
    return UNCHECKED;
  }
  if (row.accounts.length > 0) {
    if (!row.accounts.some(broken)) {
      return row.accounts.some(({ state }) => state === "connecting")
        ? CHECKING
        : UNCHECKED;
    }
    return row.accounts.some((account) => nextFor(account) === "sign_in")
      ? NEEDS_SIGN_IN
      : NEEDS_ATTENTION;
  }
  if (connectable(row)) {
    return { label: "Not connected", status: "disconnected" };
  }
  return notHereYet(row) ? NOT_YET : UNCHECKED;
};

const REFUSAL_WORDS: Readonly<
  Record<Exclude<McpAccountRefused["code"], "removal_incomplete">, string>
> = {
  cant_check: CANT_CHECK,
  changed: "This account was changed outside this page, so it's left alone.",
  grant_changed:
    "The sign-in or agent access changed. Check the account and confirm again.",
  guard_missing: "You can't sign in here yet.",
  label_invalid: "This account couldn't be added.",
  label_taken:
    "The account couldn't be added just now. Reload the page and try again.",
  not_connects: "That account wasn't added here, so it can't be changed here.",
  not_managing: "This can't be changed here yet. Try again in a moment.",
  not_mcp_client: "This service's accounts aren't added here.",
  refused: "That didn't go through.",
  set_up_by_hand:
    "Something set up outside this page uses this account's name, so it's left alone.",
  sign_in_unavailable: START_AGAIN,
  title_reserved: "The page uses that name itself. Pick another.",
  title_taken: "Another account already has that name. Pick another.",
  unsupported: "Accounts can't be added or removed here yet.",
};

const STEP_WORDS: Readonly<
  Record<NonNullable<McpAccountRefused["step"]>, string>
> = {
  confirm: "It isn't removed yet. Remove it again in a moment.",
  remove: "It's signed out, but not removed yet. Remove it again.",
  sign_out: "It isn't removed: signing out didn't go through. Remove it again.",
};

const MANUAL_REFUSALS: Partial<Record<McpAccountRefused["code"], string>> = {
  changed: "This connection changed. Check it and try again.",
  unsupported: "This can't be managed here yet.",
  sign_in_unavailable: START_AGAIN,
  guard_missing: REFUSAL_WORDS.guard_missing,
  cant_check: CANT_CHECK,
};

export const manualRefusal = ({ code }: McpAccountRefused): string =>
  MANUAL_REFUSALS[code] ?? "That didn't go through. Check its settings.";

/** A refusal of connect's in the page's words: from its code and step alone. */
export const refusalWords = (
  refusal: Pick<McpAccountRefused, "code" | "step">
): string => {
  if (refusal.code === "removal_incomplete") {
    return refusal.step === undefined
      ? STEP_WORDS.confirm
      : STEP_WORDS[refusal.step];
  }
  const reason = REFUSAL_WORDS[refusal.code];
  return refusal.step === "remove"
    ? `It's signed out, but not removed. ${reason}`
    : reason;
};

/**
 * Opens an address connect answers in a new tab: the tab opens first, inside the click, and goes
 * to the address once `ask` gives it. Rejects with a SaidHere for the person, or whatever `ask`
 * rejected with; the tab is closed then.
 */
export const openInTab = async (
  browser: Opener,
  ask: () => Promise<string>,
  onStart?: () => () => void
): Promise<void> => {
  const tab = browser.open("", "_blank");
  if (tab === null) {
    throw new SaidHere({
      message:
        "The browser did not open a new tab. Allow this console to open tabs and try again.",
    });
  }
  tab.opener = null;
  let finishStart: (() => void) | undefined;
  try {
    // Track the request only once the browser has opened the tab.
    finishStart = onStart?.();
    // Managed accounts open the provider's OAuth address directly.
    const where = signInAddress(await ask(), browser.host);
    if ("why" in where) {
      throw new SaidHere({ message: where.why });
    }
    if (tab.closed) {
      throw new SaidHere({
        message: "The sign-in tab was closed before it opened.",
      });
    }
    tab.location.replace(where.href);
  } catch (error) {
    // Only a setup refusal needs its explanation after the row leaves this tab.
    if (error instanceof SaidHere && error.serviceNotReady === true) {
      finishStart = undefined;
    }
    tab.close();
    throw error;
  } finally {
    finishStart?.();
  }
};

/** The same service appears once in All, regardless of how many accounts it has. */
export interface McpServiceShown {
  readonly id: string;
  readonly name: string;
  readonly logo?: string | undefined;
  readonly notYet?: string | undefined;
  readonly row?: McpRow | undefined;
  /** Labels a new account can't have, beside its row's: names set up outside this page. */
  readonly taken?: readonly string[];
  readonly manual?: ManualAccount;
}

export const mcpServicesOf = (
  services: readonly ServiceEntry[],
  rows: readonly McpRow[],
  manual: readonly ManualAccount[] = []
): readonly McpServiceShown[] => [
  ...services.flatMap(({ takes, id, name, declared, connecting }) =>
    takes === "mcp_client"
      ? [
          {
            id,
            name,
            logo: declared?.logo,
            notYet: connecting?.not_yet,
            row: rows.find((row) => row.service === id),
            taken: manual.flatMap(({ server }) =>
              server.startsWith(`${id}-`) ? [labelOf(server, id)] : []
            ),
          },
        ]
      : []
  ),
  // A name in mcp-client isn't a worker id or a service declaration.
  ...manual.map((account) => ({
    id: `manual/${account.server}`,
    name: `${account.server} (MCP)`,
    manual: account,
  })),
];

export const mcpUnder = (services: readonly McpServiceShown[], tab: Tab) => {
  if (tab === "all") {
    return services;
  }
  return services.filter(({ row, notYet, manual }) => {
    if (manual !== undefined) {
      if (tab === "connected") {
        return manual.state === "connected";
      }
      return (
        tab === "attention" &&
        (!STANDS.has(manual.state) ||
          manual.blocked !== undefined ||
          !manual.approved ||
          manual.pending)
      );
    }
    if (tab === "connected") {
      return (
        row !== undefined &&
        row.accounts.some((account) => account.state === "connected")
      );
    }
    if (notYet !== undefined) {
      return (
        tab === "attention" &&
        row !== undefined &&
        row.accounts.some((account) => account.removal_incomplete !== undefined)
      );
    }
    if (tab === "available") {
      return row?.accounts.length === 0 && connectable(row);
    }
    // Without an account nothing of the person's is broken: such a row is in All alone.
    return (
      row !== undefined &&
      row.accounts.length > 0 &&
      (notHereYet(row) || row.accounts.some(broken))
    );
  });
};
