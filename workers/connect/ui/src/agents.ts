// What the coding agents page says, in the person's words: its purpose, setup and permissions; an
// agent key added or revoked; when each was made; and why a name is needed. Kept apart from React
// so tests read it directly.
import type { mcpClientsShown } from "../../src/contracts.ts";
import { dayOf } from "./declared.ts";

export const ACCESS_PURPOSE =
  "Give each coding tool, such as Claude Code or Codex, its own key so you can revoke access separately.";

export const ACCESS_SETUP =
  "Add this address as a remote server in your tool’s MCP settings. Choose Bearer authentication. This page can’t show the key, so ask your server administrator for help setting it up.";

export const ACCESS_PERMISSIONS =
  "Anyone with this key can use read-only tools to access anything your connected accounts can read, including sensitive data. Calls that need approval are refused. No other tool can approve them.";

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

export const agentAdded = (label: string): string =>
  `Created a key for ${label}. The server keeps it with your other secrets. Ask your server administrator to help add it to your tool’s MCP settings.`;

/** What the page says once Revoke went through, or found the key already gone. */
export const agentRevoked = (label: string, revoked: boolean): string =>
  revoked
    ? `${label}'s key is revoked. It stops working after the server checks access again. A request already being checked may still finish. Remove it from the coding tool's MCP settings too.`
    : `${label}'s key was already revoked.`;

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
  const sure = await ask(revokeAsk(agent.label));
  if (sure) {
    revoke({ id: agent.id, label: agent.label });
  }
  return sure;
};

/** The key label the form uses, trimmed; none when nothing but spaces was typed. */
export const nameOf = (typed: string): string | null => {
  const name = typed.trim();
  return name === "" ? null : name;
};

/** What the label field says when Create key is pressed with no label. */
export const NAME_NEEDED = "Give this key a label first, such as laptop.";

/** When an agent was added, as its row shows it; nothing for one added before that was kept. */
export const madeLine = (made: string | undefined, now?: Date): string | null =>
  made === undefined || Number.isNaN(Date.parse(made))
    ? null
    : `Added ${dayOf(made, now)}`;
