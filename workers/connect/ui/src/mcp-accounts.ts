// What the page says of an MCP server's accounts (connect::mcp-accounts::*), with no React in it:
// each account's state, the row's own state (the guard, mcp-client answering), and each refusal,
// all in the page's own words from connect's codes, never anything mcp-client said. And opening
// an account's sign-in in a tab of its own, which opens inside the click so no popup blocker
// stops it, cut from this page before it goes anywhere, and closed when there is nowhere to go.
import type {
  mcpAccountsList,
  McpAccountRefused,
  McpAccountState,
} from "../../src/contracts.ts";
import { labelFits } from "../../src/mcp-names.ts";
import { signInAddress } from "../../src/sign-in-address.ts";
import { SaidHere } from "./failure-words.ts";
import type { Tab } from "./look.ts";
import type { Opener } from "./sign-in-tab.ts";
import type { ServiceEntry } from "./suites.ts";
import type { McpWait } from "./waiting.ts";

/** One MCP server's row as connect::mcp-accounts::list answers it. */
export type McpRow = (typeof mcpAccountsList.output.Type)["services"][number];
export type McpAccountRow = McpRow["accounts"][number];
export type ManualAccount = NonNullable<
  (typeof mcpAccountsList.output.Type)["manual"]
>[number];

/** The rule a label keeps, shown under its field. */
export const LABEL_RULE = "Lowercase letters, digits and dashes, such as work.";

/** A label as connect takes it, or null when it can't be one (the field says LABEL_RULE). */
export const labelOf = (service: string, given: string): string | null => {
  const label = given.trim();
  return labelFits(service, label) ? label : null;
};

const STATE_WORDS: Readonly<Record<McpAccountState, string>> = {
  config_error: "mcp-client can't use this account's settings",
  connected: "Connected",
  connecting: "Connecting",
  disabled: "Turned off in mcp-client",
  not_listed: "Not in mcp-client's list",
  remove_and_add: "Settings changed. Remove this account and add it again.",
  sign_in_again: "Sign in again",
  unapproved: "Not finished: add it again to finish",
  unavailable: "The server can't be reached right now",
  unknown: "Can't check",
};

/** An account's state in a few words. */
export const stateWords = (row: McpAccountRow): string => {
  if (row.by === "hand") {
    return `Set up by hand in mcp-client · ${STATE_WORDS[row.state]}`;
  }
  if (row.by === "conflict") {
    return `Another entry set up by hand in mcp-client has this name · ${STATE_WORDS[row.state]}`;
  }
  return row.removal_incomplete === undefined
    ? STATE_WORDS[row.state]
    : "Removal incomplete: press Remove again";
};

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

/** Why accounts can't be added now, or null when they can. */
export const waitingFor = (row: McpRow): string | null => {
  if (row.mcp_client === "cant_check") {
    return "Can't check: mcp-client isn't answering right now. Return to this tab to check again.";
  }
  if (row.mcp_client === "not_managing") {
    return "This server's mcp-client isn't set up to let this page manage accounts, or it was just starting. Try again in a moment.";
  }
  if (row.mcp_client === "unsupported") {
    return "This server's mcp-client can't add or remove accounts yet.";
  }
  if (row.guard === "missing") {
    return `Waiting for the guard. Check that agent-guard is active and its deny list includes ${row.guard_glob}.`;
  }
  return row.guard === "unknown"
    ? "Waiting for the guard. Sign-in is unavailable until agent-guard answers."
    : null;
};

const REFUSAL_WORDS: Readonly<
  Record<Exclude<McpAccountRefused["code"], "removal_incomplete">, string>
> = {
  cant_check:
    "mcp-client isn't answering. Check the account before trying again.",
  changed:
    "This account's entry in mcp-client isn't the one added here, so it's left alone.",
  grant_changed:
    "The sign-in or agent access changed. Check the account and confirm again.",
  guard_missing:
    "Waiting for the guard: agent-guard has to deny agents this server's tools first.",
  label_invalid: `That name can't be used. ${LABEL_RULE}`,
  label_taken: "That name is taken. Pick another.",
  not_connects: "That account wasn't added here, so it's left alone.",
  not_managing:
    "This server's mcp-client isn't set up to let this page manage accounts, or it was just starting. Try again in a moment.",
  not_mcp_client: "This service's accounts aren't added here.",
  refused: "mcp-client refused this entry.",
  set_up_by_hand:
    "An entry with that name was set up by hand in mcp-client, so it's left alone. Pick another name.",
  sign_in_unavailable:
    "The sign-in couldn't be started. Try Sign in again in a moment.",
  unsupported: "This server's mcp-client can't add or remove accounts yet.",
};

const STEP_WORDS: Readonly<
  Record<NonNullable<McpAccountRefused["step"]>, string>
> = {
  confirm:
    "Removal isn't confirmed yet: mcp-client still lists it. Press Remove again.",
  remove:
    "Removal stopped: mcp-client didn't remove the entry. Press Remove again.",
  sign_out:
    "Removal stopped: signing out didn't go through. Press Remove again.",
};

const MANUAL_REFUSALS: Partial<Record<McpAccountRefused["code"], string>> = {
  changed: "This server changed. Check its current status and try again.",
  unsupported: "Update MCP client to manage this connection here.",
  sign_in_unavailable: REFUSAL_WORDS.sign_in_unavailable,
  guard_missing: REFUSAL_WORDS.guard_missing,
  cant_check: REFUSAL_WORDS.cant_check,
};

export const manualRefusal = ({ code }: McpAccountRefused): string =>
  MANUAL_REFUSALS[code] ??
  "MCP client refused this action. Check the server settings.";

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
    ? `Removal stopped after sign-out. ${reason}`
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
        (manual.state !== "connected" ||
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
      return row?.accounts.length === 0 && waitingFor(row) === null;
    }
    return (
      row === undefined ||
      waitingFor(row) !== null ||
      row.accounts.some(
        (account) =>
          account.state !== "connected" ||
          account.by === "conflict" ||
          account.removal_incomplete !== undefined
      )
    );
  });
};
