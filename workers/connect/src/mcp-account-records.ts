// What connect keeps of an MCP server's accounts (auth.type "mcp_client"): only a record that it
// added an entry to mcp-client, and exactly which (its service, name, address and fingerprint),
// with the step a removal stopped at. Never a credential: mcp-client keeps those. And which
// services these are: declared by whoever runs the engine, taken, of that auth type.
import { Effect, Option, Schema, Struct } from "effect";

import { services } from "./accounts.ts";
import type { McpEntry } from "./callees.ts";
import { McpRemovalStep, UnknownService } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { acceptedFor, Declared } from "./declared-entries.ts";
import { refused } from "./mcp-client-calls.ts";
import type { Managed } from "./mcp-client-calls.ts";
import { collection } from "./records.ts";

/** What connect keeps of an account it added: that it added it, and exactly what. */
export const KeptMcpAccount = Schema.Struct({
  fingerprint: Schema.String,
  label: Schema.String,
  removing: Schema.optionalKey(McpRemovalStep),
  server: Schema.String,
  service: Schema.String,
  url: Schema.String,
  written_at: Schema.String,
});
export type KeptMcpAccountRecord = typeof KeptMcpAccount.Type;

/** The accounts connect added, by their entry's name in mcp-client. */
export const mcpAccounts = collection("connect.mcp-accounts", KeptMcpAccount);

/** A new sign-in supersedes only the unfinished removal seen when it started. */
export const resumeAccount = (before: KeptMcpAccountRecord | undefined) =>
  before?.removing === undefined
    ? Effect.void
    : mcpAccounts
        .modify(before.server, (current) =>
          current.written_at === before.written_at &&
          current.fingerprint === before.fingerprint &&
          current.removing === before.removing
            ? Option.some(Struct.omit(current, ["removing"]))
            : Option.none()
        )
        .pipe(Effect.asVoid);

/** A service whose accounts are mcp-client entries. */
export type McpService = Service & {
  readonly auth: Extract<Service["auth"], { type: "mcp_client" }>;
};

export const isMcpClient = (service: Service): service is McpService =>
  service.auth.type === "mcp_client";

/** The entry an account of this service is, always exactly this. */
export const entryOf = (service: McpService): typeof McpEntry.Type => ({
  auth: { type: "oauth" },
  type: "http",
  url: service.auth.url,
});

/** Every service id connect knows, registered or declared, taken or not. */
export const serviceIds = Effect.gen(function* serviceIds() {
  const registered = (yield* services.list).map(({ id }) => id);
  const declared = (yield* Declared).entries.flatMap(({ id }) =>
    id === null ? [] : [id]
  );
  return [...new Set([...registered, ...declared])];
});

/** Every declared MCP server whose accounts connect adds, by id. */
export const mcpServices = Effect.gen(function* mcpServices() {
  const found: McpService[] = [];
  for (const service of yield* services.list) {
    if (
      isMcpClient(service) &&
      (yield* acceptedFor(service.id)) !== undefined
    ) {
      found.push(service);
    }
  }
  return found.toSorted((a, b) => a.id.localeCompare(b.id));
});

/** A declared MCP server whose accounts connect adds; refused for any other service. */
export const mcpService = Effect.fn("connect.mcpService")(function* mcpService(
  id: string
) {
  const service = yield* services.get(id);
  if (Option.isNone(service)) {
    const known = (yield* services.list).map((each) => each.id);
    return yield* new UnknownService({ known, service: id });
  }
  if (
    !isMcpClient(service.value) ||
    (yield* acceptedFor(service.value.id)) === undefined
  ) {
    return yield* refused("not_mcp_client");
  }
  return service.value;
});

/** The entry mcp-client keeps for connect under this name, if any. */
export const findManaged = (listed: readonly Managed[], server: string) =>
  listed.find((each) => each.server === server);
