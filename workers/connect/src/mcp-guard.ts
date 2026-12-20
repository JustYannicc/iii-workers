// Whether agent-guard keeps agents away from an MCP server's accounts, decided from its status and
// nothing else: the one rule connect approves an account by. Today the rule is that agent-guard's
// deny list holds exactly mcp::<service id>-*::*, every tool of every entry of the service, since
// mcp-client names its tools mcp::<server>::<tool>. Pure: the call is mcp-client-calls.ts's.
import type { status } from "agent-guard/contracts";
import { Option } from "effect";

/** The exact entry agent-guard's deny list must hold for a service's accounts. */
export const guardGlob = (service: string) => `mcp::${service}-*::*`;

/** Why agent-guard does not cover a service's accounts: what its deny list lacks. */
export interface GuardGap {
  readonly code: "guard_missing";
  readonly glob: string;
}

/**
 * Why agent-guard's status does not keep agents from every tool of this service's accounts, or
 * none when it does.
 */
export const guardCovers = (
  answer: Pick<typeof status.output.Type, "deny">,
  service: string
): Option.Option<GuardGap> => {
  const glob = guardGlob(service);
  return answer.deny.includes(glob)
    ? Option.none()
    : Option.some({ code: "guard_missing", glob });
};
