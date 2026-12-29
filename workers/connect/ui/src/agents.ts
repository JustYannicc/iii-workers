// What the coding agents page says, in the person's words: its purpose, setup and permissions; why
// no key can be made; a key revoked; and when each was made. Kept apart from React so tests read it
// directly.
import type { mcpClientsShown } from "../../src/contracts.ts";
import { dayOf } from "./declared.ts";

export const ACCESS_PURPOSE =
  "Give each coding tool, such as Claude Code or Codex, its own key so you can revoke access separately.";

export const ACCESS_SETUP =
  "Create key opens a page that saves the key with your other credentials and shows it once, with the line to run in Claude Code, Codex or T3 Code.";

export const ACCESS_PERMISSIONS =
  "Anyone with a key can read anything your connected accounts can read, including sensitive data, unless the key is held to a list of functions. Where this server allows it, a key can also make changes without asking you. Calls that need approval are refused. No other tool can approve them.";

type Endpoint = (typeof mcpClientsShown.output.Type)["endpoint"];

// Only a future reachability check could supply verified. A configured URL never implies it.
export type AgentEndpoint =
  | Endpoint
  | {
      readonly state: "verified";
      readonly url: string;
      readonly auth: "bearer";
    };

const addressLines = {
  configured: "Address not checked yet. Your tool may be unable to reach it.",
  verified: "Reachability verified.",
  not_configured: "No external address is configured on this server.",
  unknown:
    "This page can’t tell whether the server has an external MCP address.",
};

export const addressLine = (endpoint?: AgentEndpoint) =>
  addressLines[endpoint?.state ?? "unknown"];

type Create = (typeof mcpClientsShown.output.Type)["create"];

/** Why no key can be made here, in words; nothing when one can. */
export const noKeyLine = (create?: Create): string | null => {
  if (create === undefined) {
    return "Keys can’t be made here until iii is updated.";
  }
  if (create.state === "open") {
    return null;
  }
  return create.why === "no_tailnet"
    ? "Keys can only be made over your tailnet, and this server has no tailnet address set."
    : "Keys can only be made by a person this server is told to trust, and it names nobody yet.";
};

/** What the page says once Revoke went through, or found the key already gone. */
export const agentRevoked = (label: string, revoked: boolean): string =>
  revoked
    ? `${label}'s key is revoked. It stops working after the server checks access again. A request already being checked may still finish. Remove it from the coding tool's MCP settings too.`
    : `${label}'s key was already revoked.`;

/** Above the keys connect made itself, for iii's own chats. */
export const OWN_CHATS =
  "Made by iii itself for its own chats. There is nothing for you to do here.";

/** What the page says once a new key was asked for one of iii's own chats. */
export const ownKeyMade = (label: string, made: boolean): string =>
  made
    ? `${label} has a new key. The chat uses it once it is set up again on the server.`
    : `${label} got no new key. Its key may be there already, or it could not be saved. Reopen this page to see.`;

/** What Revoke asks before it acts on the key of one of iii's own chats. */
const revokeOwnAsk = (label: string) => ({
  confirmLabel: "Revoke",
  description:
    "This is the key of iii's own chat, not of a coding tool of yours. Without it that chat can't use anything of iii's. iii makes no other key by itself: ask for one here when you want it back.",
  title: `Revoke ${label}?`,
  tone: "danger" as const,
});

/** What Revoke asks before it acts. */
export const revokeAsk = (label: string) => ({
  confirmLabel: "Revoke",
  description:
    "It stops working after the server checks access again. A request already being checked may still finish. Remove it from the coding tool's MCP settings too. To restore access, create a new key and update those settings.",
  title: `Revoke ${label}?`,
  tone: "danger" as const,
});

/** What Revoke asks, as the console's confirm takes it. */
export type RevokeQuestion = ReturnType<typeof revokeAsk>;

/** An agent as its row shows it. */
export interface AgentRow {
  readonly id: string;
  readonly label: string;
  /** Set on a key connect made itself, for one of iii's own chats. */
  readonly own?: true;
}

/**
 * Revoke on a row: asks once, with `ask` (the console's confirm), and revokes only on yes, by the
 * agent's id; whether it did.
 */
export const revokeAfterAsking = async (
  agent: AgentRow,
  ask: (question: RevokeQuestion) => Promise<boolean>,
  revoke: (agent: AgentRow) => void
): Promise<boolean> => {
  const sure = await ask((agent.own ? revokeOwnAsk : revokeAsk)(agent.label));
  if (sure) {
    revoke({ id: agent.id, label: agent.label });
  }
  return sure;
};

/** How many functions a row names before the rest are behind a press. */
export const NAMED_AT_ONCE = 3;

/** What an agent may use, as its row shows it: the functions it is held to, the first three by id. */
export const limitLine = (functions: readonly string[] | undefined): string => {
  if (functions === undefined) {
    return "Can use everything offered here";
  }
  const rest = functions.length - NAMED_AT_ONCE;
  const more = rest > 0 ? ` and ${rest} more` : "";
  return `Can use only ${functions.slice(0, NAMED_AT_ONCE).join(", ")}${more}`;
};

/** When an agent was added, as its row shows it; nothing for one added before that was kept. */
export const madeLine = (made: string | undefined, now?: Date): string | null =>
  made === undefined || Number.isNaN(Date.parse(made))
    ? null
    : `Added ${dayOf(made, now)}`;
