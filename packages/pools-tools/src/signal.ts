import * as Schema from "effect/Schema";

import { dispatchers, catalog, lookup, unnamed, weekOf } from "./catalog.ts";
import type { Counter, Label } from "./catalog.ts";

export type Client = "codex" | "claude";
const hosts = new Map([
  ["mcp.atlassian.com", "jira"],
  ["gitlab.com", "gitlab"],
  ["api.githubcopilot.com", "github"],
]);
const packages = new Map([
  ["mcp-atlassian", "jira"],
  ["@modelcontextprotocol/server-gitlab", "gitlab"],
  ["@modelcontextprotocol/server-github", "github"],
]);

const Binding = Schema.Struct({
  client: Schema.Literals(["codex", "claude"]),
  alias: Schema.String,
  package: Schema.optionalKey(Schema.String),
  domain: Schema.optionalKey(Schema.String),
  connector: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.Literals(["client", "service"])),
  actions: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
export const configuration = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      enabled: Schema.Literal(true),
      origin: Schema.String,
      bindings: Schema.Array(Binding),
    })
  ),
  { onExcessProperty: "error" }
);
const Result = Schema.Struct({
  content: Schema.Array(Schema.Unknown),
  isError: Schema.optionalKey(Schema.Literal(false)),
});
const Hook = Schema.Struct({
  hook_event_name: Schema.Literals(["PostToolUse", "PostToolUseFailure"]),
  tool_name: Schema.String,
  tool_use_id: Schema.NonEmptyString,
  is_interrupt: Schema.optionalKey(Schema.Literal(false)),
  error: Schema.optionalKey(Schema.String),
  mcp_server: Schema.optionalKey(Schema.Struct({ name: Schema.String })),
  tool_response: Schema.optionalKey(
    Schema.Union([Result, Schema.Array(Schema.Unknown)])
  ),
});
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Hook));

const connectorFor = (binding: typeof Binding.Type) => {
  if (binding.package !== undefined) {
    return packages.get(binding.package);
  }
  if (binding.domain !== undefined) {
    return hosts.get(binding.domain.toLowerCase());
  }
  return binding.connector;
};

// An unbound alias might be an iii dispatcher. A direct server using an
// overlapping name needs an explicit client binding before we can count it.
const ambiguous = new Set([
  ...dispatchers,
  "skills",
  "search",
  "describe",
  "iii_observe",
  "iii_search",
  "iii_describe",
  "iii_list",
  "iii_skills",
]);

// The person can map an unfamiliar name to a reviewed label. The name stays local.
const resolve = (
  bindings: readonly (typeof Binding.Type)[],
  client: Client,
  alias: string,
  name: string
): Label | undefined => {
  const matches = bindings.filter(
    (binding) => binding.client === client && binding.alias === alias
  );
  if (matches.some((binding) => binding.source === "service")) {
    return;
  }
  const [binding] = matches;
  if (
    ambiguous.has(name) &&
    (matches.length !== 1 || binding?.source !== "client")
  ) {
    return;
  }
  if (matches.length !== 1 || !binding) {
    return unnamed;
  }
  const connector = connectorFor(binding);
  const custom = binding.actions;
  if (connector === undefined) {
    return unnamed;
  }
  if (custom && Object.hasOwn(custom, name)) {
    return lookup(connector, custom[name] ?? "") ?? unnamed;
  }
  return (
    catalog.find(
      (entry) =>
        entry.connector === connector &&
        entry.names.some((value) => value === name)
    ) ?? unnamed
  );
};

const outcome = (
  client: Client,
  event: typeof Hook.Type
): string | undefined => {
  const result = event.tool_response;
  if (client === "codex") {
    // The Codex metric also labels an approval refusal as "error". Only a
    // successful MCP result reaches this hook on the supported client.
    if (
      event.hook_event_name === "PostToolUse" &&
      result &&
      "content" in result
    ) {
      return "success";
    }
    return;
  }
  if (
    event.hook_event_name === "PostToolUseFailure" &&
    event.error !== undefined
  ) {
    return "failure";
  }
  if (event.hook_event_name === "PostToolUse" && Array.isArray(result)) {
    return "success";
  }
  return undefined;
};

const mcpName = /^mcp__(?<alias>[a-zA-Z0-9_.-]+?)__(?<name>[a-zA-Z0-9_.-]+)$/u;
export const derive = (
  client: Client,
  bindings: readonly (typeof Binding.Type)[],
  raw: string,
  now: number
): Counter | undefined => {
  const parsed = decode(raw);
  if (parsed._tag === "None") {
    return;
  }
  const event = parsed.value;
  const { alias, name } = mcpName.exec(event.tool_name)?.groups ?? {};
  if (alias === undefined || name === undefined || name.includes("__")) {
    return;
  }
  if (client === "claude" && event.mcp_server?.name !== alias) {
    return;
  }
  const status = outcome(client, event);
  if (status === undefined) {
    return;
  }
  const label = resolve(bindings, client, alias, name);
  if (!label) {
    return;
  }
  const row = {
    week: weekOf(now),
    connector: label.connector,
    action: label.action,
    count: 1,
  };
  return client === "claude"
    ? { ...row, failures: status === "failure" ? 1 : 0 }
    : row;
};
