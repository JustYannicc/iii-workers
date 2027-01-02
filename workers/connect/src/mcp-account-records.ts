// Connect records the entries it added to mcp-client and any unfinished removal
// on each one. Only mcp-client holds the credentials.
import { Effect, Option, Schema, Struct } from "effect";

import { services } from "./accounts.ts";
import { McpEntry } from "./callees.ts";
import { McpRemovalStep, UnknownService } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { acceptedFor, Declared } from "./declared-entries.ts";
import { refused } from "./mcp-client-calls.ts";
import type { Managed } from "./mcp-client-calls.ts";
import { collection } from "./records.ts";

/**
 * What connect keeps of an account it added: that it added it, and exactly what. A record of an
 * earlier connect may also hold a `grant`, which is not read and goes at the record's next write.
 */
export const KeptMcpAccount = Schema.Struct({
  // Earlier records were always bare OAuth.
  auth: Schema.optionalKey(McpEntry.fields.auth),
  fingerprint: Schema.String,
  // Recovery only. Never authorizes a sign-in.
  pending_fingerprint: Schema.optionalKey(Schema.String),
  label: Schema.String,
  // Written by an earlier connect, and kept for one: nothing here reads it.
  revision: Schema.optionalKey(Schema.String),
  removing: Schema.optionalKey(McpRemovalStep),
  server: Schema.String,
  service: Schema.String,
  // What the person called it with Rename. A new sign-in or entry keeps it.
  title: Schema.optionalKey(Schema.String),
  url: Schema.String,
  written_at: Schema.String,
});
export type KeptMcpAccountRecord = typeof KeptMcpAccount.Type;

/** The accounts connect added, by their entry's name in mcp-client. */
export const mcpAccounts = collection("connect.mcp-accounts", KeptMcpAccount);

/** A stale put that stopped before Connect could record the new entry. */
export const interruptedPut = (
  record: KeptMcpAccountRecord | undefined,
  mine: Managed
) =>
  mine.stale === true &&
  (record === undefined || record.pending_fingerprint === mine.fingerprint);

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
  auth: {
    ...Struct.pick(service.auth, ["client_metadata_url", "scopes"]),
    type: "oauth",
  },
  type: "http",
  url: service.auth.url,
});

/** Every service id connect knows, registered or declared, taken or not. */
export const serviceIdsOf = Effect.fnUntraced(function* serviceIdsOf(
  servicesHere: readonly Service[]
) {
  const registered = servicesHere.map(({ id }) => id);
  const declared = (yield* Declared).entries.flatMap(({ id }) =>
    id === null ? [] : [id]
  );
  return [...new Set([...registered, ...declared])];
});

export const serviceIds = Effect.gen(function* serviceIds() {
  return yield* serviceIdsOf(yield* services.list);
});

/** Every declared MCP server whose accounts connect adds, by id. */
export const mcpServices = Effect.fnUntraced(function* mcpServices(
  registered: readonly Service[]
) {
  const found: McpService[] = [];
  for (const service of registered) {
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
