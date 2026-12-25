// Whether agent-guard holds agents back from an MCP server's accounts, decided from its status and
// nothing else: the one rule connect approves an account by. The guard must be hooked, and either of
// two settings must hold. Its deny list holds exactly mcp::<service id>-*::*, every tool of every
// entry of the service, since mcp-client names its tools mcp::<server>::<tool>. Or it refuses what
// nobody named (mode default_deny) and holds every MCP tool to its server's read-only mark
// (readOnlyOnly has exactly mcp::*), so a new account opens only the tools somebody named, and those
// only while marked or once the person approves. Pure: the call is mcp-client-calls.ts's.
import type { status } from "agent-guard/contracts";
import { Option } from "effect";

/** The exact entry that keeps a service's accounts from agents in agent-guard's deny list. */
export const guardGlob = (service: string) => `mcp::${service}-*::*`;

/** What readOnlyOnly must hold for a guard that refuses what nobody named. */
const EVERY_MCP_TOOL = "mcp::*";

/** Why agent-guard does not cover a service's accounts, with the deny entry that would. */
export interface GuardGap {
  readonly code: "guard_missing";
  readonly glob: string;
}

/**
 * Why agent-guard's status does not keep agents from the tools of this service's accounts that
 * nobody opened to them, or none when it does.
 */
export const guardCovers = (
  answer: Pick<
    typeof status.output.Type,
    "deny" | "hooked" | "mode" | "readOnlyOnly"
  >,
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
