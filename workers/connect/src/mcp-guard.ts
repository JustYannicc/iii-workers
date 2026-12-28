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
 * Whether agent-guard refuses every MCP tool nobody named, and opens a named one only by its
 * server's read-only mark or the person's yes. It goes by the server's name: an entry for
 * `<service>-*` also names one set up by hand under such a name.
 */
export const refusesUnnamed = ({
  hooked,
  mode,
  readOnlyOnly,
}: Omit<Guard, "deny">): boolean =>
  hooked && mode === "default_deny" && readOnlyOnly.includes(EVERY_MCP_TOOL);

/**
 * Why agent-guard's status does not keep agents from the tools of this service's accounts that
 * nobody opened to them, or none when it does.
 */
export const guardCovers = (
  answer: Guard,
  service: string
): Option.Option<GuardGap> => {
  const glob = guardGlob(service);
  return (answer.hooked && answer.deny.includes(glob)) || refusesUnnamed(answer)
    ? Option.none()
    : Option.some({ code: "guard_missing", glob });
};

/**
 * What the page says agents can do with one account of a service, or none while no call goes through
 * the guard. Any deny entry that takes in all of the account's tools closes it, also a wider one.
 */
export const agentsMay = (
  answer: Guard,
  service: string,
  server: string
): McpAgents | undefined => {
  if (!answer.hooked) {
    return undefined;
  }
  const closed = (deny: readonly string[]) =>
    firstMatch(deny, `mcp::${server}::*`, undefined) !== undefined;
  if (closed(answer.deny)) {
    return "nothing";
  }
  // One written for a namespace (`default/mcp::…`) may close it or not: which one mcp-client is in
  // is not known here.
  if (closed(answer.deny.map((entry) => entry.slice(entry.indexOf("/") + 1)))) {
    return "depends";
  }
  return Option.isNone(guardCovers(answer, service)) ? "opened" : "depends";
};
