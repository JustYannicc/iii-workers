// What the page says of an MCP server's accounts (connect::mcp-accounts::*), with no React in it:
// what each account is called, why accounts can't be connected now, and each refusal, all in the
// page's own plain words from connect's codes. What stands behind a code (which worker did not
// answer, which rule is missing) is on connect's wide events, never here. And opening an account's sign-in in a tab of its own, which opens inside the click so no
// popup blocker stops it, cut from this page before it goes anywhere, and closed when there is
// nowhere to go.
import type {
  mcpAccountsList,
  McpAccountRefused,
} from "../../src/contracts.ts";
import { labelFits, labelOf } from "../../src/mcp-names.ts";
import { mcpTitles, whyNotTitle } from "../../src/mcp-titles.ts";
import { freeName, isOwnLabel } from "../../src/own-label.ts";
import { signInAddress } from "../../src/sign-in-address.ts";
import { aloud, calledAmong, labelNumber, openly } from "./called.ts";
import type { Called } from "./called.ts";
import { attemptWords, SaidHere } from "./failure-words.ts";
import type { Tab } from "./look.ts";
import type { Opener } from "./sign-in-tab.ts";
import { MOST_TITLE_LENGTH } from "./steps.ts";
import type { ServiceEntry } from "./suites.ts";
import type { McpWait } from "./waiting.ts";

/**
 * How long a client may take from the end of a sign-in until it connects with it: it fetches the
 * token first. While it is connecting nothing is counted, since it gives that up by itself.
 */
export const CONNECTS_WITHIN_MS = 20_000;

/** One MCP server's row as connect::mcp-accounts::list answers it. */
export type McpRow =
  (typeof mcpAccountsList.output.Type)["services"][number] & {
    /** The page could not read the list again: the row is as it was last read. */
    readonly unread?: true;
  };
export type McpAccountRow = McpRow["accounts"][number];
export type Proposal = NonNullable<
  (typeof mcpAccountsList.output.Type)["proposed"]
>[number];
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

/**
 * What an account goes by on its row. Only a name the person typed can be an email or a phone
 * number: connect knows none of an MCP server's. `live`: on a stream or a shared screen.
 */
export const mcpCalled = (
  name: string,
  accounts: readonly Pick<McpAccountRow, "label" | "title">[],
  label: string,
  live: boolean
): Called =>
  calledAmong(
    accounts
      .toSorted((a, b) => labelNumber(a.label) - labelNumber(b.label))
      .map((each) => ({
        id: each.label,
        name: titleOf(name, accounts, each.label),
        // A label typed before Rename was there stays its name: no other is under it.
        isGiven: each.title !== undefined && isOwnLabel(each.label),
      })),
    live
  ).get(label) ?? openly(titleOf(name, accounts, label));

/** An account as the page's messages name it. */
export const mcpAloud = (
  name: string,
  accounts: readonly Pick<McpAccountRow, "label" | "title">[],
  label: string,
  live: boolean
): string => aloud(mcpCalled(name, accounts, label, live), name);

/** Whether a title is the page's own for an account nobody named, which holds the service's name. */
const ownTitle = (name: string, title: string) =>
  title === name || title.startsWith(`${name} `);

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

/** The name the person chose, a label they typed included; none for connect's own. */
export const chosenTitle = ({ label, title }: McpAccountRow): string =>
  title ?? (isOwnLabel(label) ? "" : label);

export const CANT_CHECK = "Can't check this right now. Try again in a moment.";
const START_AGAIN = "The sign-in couldn't be started. Try again in a moment.";
/** Whether the page offers anything for an account: only for one connect added, without a clash. */
export const actsOn = (row: McpAccountRow): boolean => row.by === "connect";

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

/** Whether a sign-in is what an account needs; one whose removal stopped halfway has that first. */
export const needsSignIn = (row: McpAccountRow): boolean =>
  row.removal_incomplete === undefined &&
  (row.state === "sign_in_again" || unfinished(row));

/** Whether a service's accounts can be connected now, as far as its row says. */
export const connectable = ({ guard, mcp_client }: McpRow): boolean =>
  mcp_client === "ready" && guard === "ready";

/** Whether a service can't be connected here at all, rather than not checked just now. */
const notHereYet = (row: McpRow | undefined): boolean =>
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
const STANDS: ReadonlySet<McpAccountRow["state"]> = new Set([
  "connected",
  "connecting",
  "unavailable",
  "unknown",
]);

/** What connect's last check of an account showed; none while nobody knows, or it needs a person. */
type Proven = Pick<McpAccountRow, "proof" | "proved_at">;

/** Whether its server refuses it, or wants a payment first: that stays until somebody acts. */
export const refuses = ({ proof }: Proven): boolean =>
  proof === "refused" || proof === "unpaid";

/**
 * Whether an account counts as connected: its server answered it, and has not refused it since. One
 * another put under a service, or another worker's, has its client's word alone (from-mcp.ts).
 */
const worksNow = (
  account: Proven &
    Partial<Pick<McpAccountRow, "by">> &
    Partial<Pick<ManualAccount, "owner">> &
    Pick<McpAccountRow, "state">
): boolean =>
  account.state === "connected" &&
  (account.by === "hand" ||
    account.owner !== undefined ||
    account.proof === "proved" ||
    (account.proof === "unreachable" && account.proved_at !== undefined));

/** Whether something of an account's is broken until somebody acts. */
const broken = (account: McpAccountRow): boolean =>
  !STANDS.has(account.state) ||
  refuses(account) ||
  account.by === "conflict" ||
  account.removal_incomplete !== undefined;

const REFUSAL_WORDS: Readonly<
  Record<Exclude<McpAccountRefused["code"], "removal_incomplete">, string>
> = {
  cant_check: CANT_CHECK,
  changed: "This account was changed outside this page, so it's left alone.",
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
  // Trying a connection again needs what a sign-in does, and may be no sign-in at all.
  guard_missing: "This can't be done here yet.",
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
        return worksNow(manual);
      }
      return (
        tab === "attention" &&
        (!STANDS.has(manual.state) ||
          refuses(manual) ||
          manual.blocked !== undefined ||
          !manual.approved ||
          (manual.pending && manual.owner === undefined))
      );
    }
    if (tab === "connected") {
      return row !== undefined && row.accounts.some(worksNow);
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
