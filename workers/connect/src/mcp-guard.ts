// Whether agent-guard holds agents back from an MCP server's accounts, decided from its status and
// nothing else: the one rule connect approves an account by. The guard must be hooked, and either of
// two settings must hold. Its deny list holds exactly mcp::<service id>-*::*, every tool of every
// entry of the service, since mcp-client names its tools mcp::<server>::<tool>. Or it refuses what
// nobody named (mode default_deny) and holds every MCP tool to its server's read-only mark
// (readOnlyOnly has exactly mcp::*), so a new account opens only the tools somebody named, and those
// only while marked or once the person approves. Pure: the call is mcp-client-calls.ts's.
import type { status } from "agent-guard/contracts";
import { firstMatch } from "agent-guard/globs";
import { Option } from "effect";

import type { McpAgents } from "./contracts.ts";

/** The exact entry that keeps a service's accounts from agents in agent-guard's deny list. */
export const guardGlob = (service: string) => `mcp::${service}-*::*`;

/** What readOnlyOnly must hold for a guard that refuses what nobody named. */
const EVERY_MCP_TOOL = "mcp::*";

/** Why agent-guard does not cover a service's accounts, with the deny entry that would. */
export interface GuardGap {
  readonly code: "guard_missing";
  readonly glob: string;
}

/** What of agent-guard's status is decided on here. */
type Guard = Pick<
  typeof status.output.Type,
  "deny" | "hooked" | "mode" | "readOnlyOnly"
>;

/**
 * Why agent-guard's status does not keep agents from the tools of this service's accounts that
 * nobody opened to them, or none when it does.
 */
export const guardCovers = (
  answer: Guard,
  service: string
): Option.Option<GuardGap> => {
  const glob = guardGlob(service);
  const onlyNamed =
    answer.mode === "default_deny" &&
    answer.readOnlyOnly.includes(EVERY_MCP_TOOL);
  return answer.hooked && (answer.deny.includes(glob) || onlyNamed)
    ? Option.none()
    : Option.some({ code: "guard_missing", glob });
};

/**
 * What the page says agents can do with a service's accounts. Any deny entry that takes in the whole
 * service closes it, also one wider than the entry an account is approved by.
 */
export const agentsMay = (answer: Guard, service: string): McpAgents => {
  if (
    answer.hooked &&
    firstMatch(answer.deny, guardGlob(service), undefined) !== undefined
  ) {
    return "nothing";
  }
  return Option.isNone(guardCovers(answer, service)) ? "opened" : "depends";
};
