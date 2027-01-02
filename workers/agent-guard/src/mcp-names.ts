// The globs `reads`, `asks` and `trustedMcpServers` take: every account of one service. iii's
// mcp-client registers a server's tool as `mcp::<server>::<tool>`, and Connect names a server
// `<service id>-<account label>`, so `mcp::<service>-*::<tool>` is one tool on every account of a
// service, accounts added later included. `asks` alone also takes `mcp::<service>-*::*`, every tool
// of those accounts. Any other text with a `*` in these settings names nothing.

import { matchesGlob } from "./globs.ts";

/** The worker that registers MCP servers' tools. An id like theirs from another worker is no such tool. */
export const MCP_CLIENT = "mcp-client";

// As mcp-client allows them: a server's name (valid_name in its config.rs) and a tool's (check_name).
const ENTRY =
  /^(?:(?<namespace>[^/*]+)\/)?mcp::(?<service>[a-z0-9][a-z0-9-]*)-\*::(?<tool>[A-Za-z0-9_-]+|\*)$/u;
const SERVERS = /^(?<service>[a-z0-9][a-z0-9-]*)-\*$/u;
const TOOL_ID =
  /^mcp::(?<server>[a-z0-9][a-z0-9-]*)::(?<tool>[A-Za-z0-9_-]+)$/u;
/** mcp-client's own read of a server's instructions, `mcp::<server>::instructions`. */
const INSTRUCTIONS = "instructions";
const ACCOUNT = /^[a-z0-9][a-z0-9-]*$/u;

/** Whether `server` is the service's with an account's part after the dash, never an empty one. */
const isAccountOf = (service: string | undefined, server: string): boolean =>
  service !== undefined &&
  server.startsWith(`${service}-`) &&
  ACCOUNT.test(server.slice(service.length + 1));

/** What an entry is held against: the function's id, where it is, and who registered it. */
interface Listed {
  readonly function_id: string;
  readonly namespace: string;
  readonly worker: string;
}

const toolOf = (fn: Pick<Listed, "worker" | "function_id">) =>
  fn.worker === MCP_CLIENT ? TOOL_ID.exec(fn.function_id)?.groups : undefined;

/** The first entry of `list` for accounts of this server's service that says `tool`, as written. */
const entryFor = (
  list: readonly string[],
  { namespace }: Listed,
  server: string | undefined,
  tool: string | undefined
): string | undefined =>
  list.find((entry) => {
    const named = ENTRY.exec(entry)?.groups;
    return (
      named !== undefined &&
      named.tool === tool &&
      (named.namespace === undefined || named.namespace === namespace) &&
      isAccountOf(named.service, server ?? "")
    );
  });

/** The first `mcp::<service>-*::<tool>` of `list` that names this function, which mcp-client registered. */
export const accountsEntry = (
  list: readonly string[],
  fn: Listed
): string | undefined => {
  const id = toolOf(fn);
  return id === undefined ? undefined : entryFor(list, fn, id.server, id.tool);
};

/**
 * Whether a `mcp::<service>-*::*` of `list` covers this function: a tool of one of the service's
 * accounts, which mcp-client registered. mcp-client's own reads of a server are no tools: most have
 * more parts, and the one that reads like a tool's id, `instructions`, is left out by its name.
 */
export const wholeServiceNamed = (
  list: readonly string[],
  fn: Listed
): boolean => {
  const id = toolOf(fn);
  return (
    id !== undefined &&
    id.tool !== INSTRUCTIONS &&
    entryFor(list, fn, id.server, "*") !== undefined
  );
};

/** Whether `trustedMcpServers` names this server: by its name, or as an account of `<service>-*`. */
export const trustsServer = (
  trusted: readonly string[],
  server: string
): boolean =>
  trusted.some(
    (entry) =>
      entry === server ||
      isAccountOf(SERVERS.exec(entry)?.groups?.service, server)
  );

export const validServer = (server: string) =>
  /^[a-z0-9][a-z0-9-]{0,23}$/u.test(server);

export const toolServer = (fn: Pick<Listed, "worker" | "function_id">) => {
  const id = toolOf(fn);
  return id?.tool === INSTRUCTIONS ? undefined : id?.server;
};

export const heldTool = (held: ReadonlySet<string> | undefined, fn: Listed) => {
  const server = toolServer(fn);
  return server !== undefined && held?.has(server) === true;
};

interface Definition {
  readonly asks: readonly string[];
  readonly reads: readonly string[];
  readonly deny: readonly string[];
  readonly trustedMcpServers: readonly string[];
}

/** A hold spans namespaces. Reserve a service's own name as well as its accounts. */
export const namedAlready = (server: string, definition: Definition) => {
  const prefix = `mcp::${server}::`;
  const covers = (entry: string) => {
    const pattern = entry.slice(entry.indexOf("/") + 1);
    return (
      ENTRY.exec(entry)?.groups?.service === server ||
      (pattern.endsWith("*") && matchesGlob(pattern, prefix, undefined))
    );
  };
  return (
    definition.deny.some(covers) ||
    definition.reads.some(covers) ||
    definition.asks.some(covers) ||
    definition.trustedMcpServers.some((entry) => {
      const service = SERVERS.exec(entry)?.groups?.service;
      return service === server || isAccountOf(service, server);
    })
  );
};

/** A change of settings takes effect on the next call, even for a hold made before it. */
export const activeServers = (
  servers: Iterable<string>,
  definition: Definition & { readonly mode: "list" | "default_deny" }
) => {
  const active = new Set<string>();
  if (definition.mode === "default_deny") {
    for (const server of servers) {
      if (!namedAlready(server, definition)) {
        active.add(server);
      }
    }
  }
  return active;
};
