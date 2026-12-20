// What the coding agents card says, in the person's words: an agent added, an agent revoked, when
// each was made, and why a name is needed. Kept apart from React so tests read it directly.
import { dayOf } from "./declared.ts";

/** What the card says once an agent is added: its key stays on this server for now. */
export const agentAdded = (label: string): string =>
  `${label} is added. Its key is kept on this server, and this page can't hand it over yet. Ask whoever runs this server to give it to the agent.`;

/** What the card says once Revoke went through, or found the agent already gone. */
export const agentRevoked = (label: string, revoked: boolean): string =>
  revoked
    ? `${label} is revoked. It can't use iii from its next request on.`
    : `${label} was already revoked.`;

/** What Revoke asks before it acts. */
export const revokeAsk = (label: string) => ({
  confirmLabel: "Revoke",
  description:
    "It can't use iii from its next request on. To use it again, add it again.",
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

/** The name Add an agent uses, trimmed; none when nothing but spaces was typed. */
export const nameOf = (typed: string): string | null => {
  const name = typed.trim();
  return name === "" ? null : name;
};

/** What the name field says when Add an agent is pressed with no name. */
export const NAME_NEEDED = "Give the agent a name first, such as laptop.";

/** When an agent was added, as its row shows it; nothing for one added before that was kept. */
export const madeLine = (made: string | undefined, now?: Date): string | null =>
  made === undefined || Number.isNaN(Date.parse(made))
    ? null
    : `Added ${dayOf(made, now)}`;
