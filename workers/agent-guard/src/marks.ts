// Whether a function is marked read-only where it comes from, read from the engine at the call.
// Only the metadata is decoded: never a schema, never anything of the call itself.
import { Duration, Effect, Option, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import { MCP_CLIENT, trustsServer } from "./mcp-names.ts";

/** The engine's description of one function, as 0.27.1 answers it; only what is read here. */
export const functionInfo = defineFunction({
  description: "One function as the engine describes it.",
  id: "engine::functions::info",
  input: Schema.Struct({
    function_id: Schema.String,
    /** The engine then looks there alone; without it, where a call naming none goes. */
    namespace: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    function_id: Schema.String,
    metadata: Schema.optionalKey(
      Schema.NullOr(Schema.Record(Schema.String, Schema.Json))
    ),
    namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
    worker_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});

/** What the guard learns of a function: read-only, a write, or nothing it can rely on. */
export type Mark =
  | { readonly kind: "read-only"; readonly why: string }
  | { readonly kind: "write"; readonly why: string }
  | { readonly kind: "unknown"; readonly why: string };

// What mcp-client writes into a function's metadata, as far as the mark goes. A server's tool
// names `tool` and carries the server's `annotations`; mcp-client's own reads of a server name
// `resource`, `instructions` or `views` (its view reader, `mcp::<server>::ui::read`) instead.
const McpMetadataSchema = Schema.Struct({
  internal: Schema.optionalKey(Schema.Unknown),
  mcp: Schema.Struct({
    annotations: Schema.optionalKey(
      Schema.Struct({ readOnlyHint: Schema.optionalKey(Schema.Unknown) })
    ),
    instructions: Schema.optionalKey(Schema.Unknown),
    resource: Schema.optionalKey(Schema.Unknown),
    server: Schema.optionalKey(Schema.String),
    tool: Schema.optionalKey(Schema.String),
    views: Schema.optionalKey(Schema.Unknown),
  }),
});
export type McpMetadata = typeof McpMetadataSchema.Type;

/** mcp-client's part of a function's metadata, when it has one. */
export const decodeMcpMetadata = Schema.decodeUnknownOption(McpMetadataSchema);

/**
 * The mark in a function's metadata, as mcp-client writes it for a server's tools and its reads.
 * A server's own mark counts only for a server named in `trusted`, and only on that server's own
 * ids: any server can mark a writing tool read-only, so a server nobody named is not believed.
 * mcp-client's own reads of a server (its resources, its instructions, its views) are mcp-client's,
 * and read whatever the server says.
 */
export const markOf = (
  functionId: string,
  decoded: Option.Option<McpMetadata>,
  trusted: readonly string[]
): Mark => {
  if (Option.isNone(decoded)) {
    return { kind: "unknown", why: "it carries no MCP server's marks" };
  }
  const { internal, mcp } = decoded.value;
  if (mcp.tool !== undefined) {
    if (mcp.server === undefined || !trustsServer(trusted, mcp.server)) {
      return {
        kind: "unknown",
        why: `its server ${mcp.server ?? "(unnamed)"} is not one whose marks are trusted here (trustedMcpServers)`,
      };
    }
    if (!functionId.startsWith(`mcp::${mcp.server}::`)) {
      return {
        kind: "unknown",
        why: `its metadata names the server ${mcp.server}, not the one in its id`,
      };
    }
    return mcp.annotations?.readOnlyHint === true
      ? { kind: "read-only", why: "its server marks it readOnlyHint" }
      : {
          kind: "write",
          why: "its server does not mark it read-only (readOnlyHint)",
        };
  }
  if (mcp.views === true) {
    // Only mcp-client's own reader of the server's views: its id, internal, as mcp-client
    // registers it. Another function claiming the mark is not believed.
    const reader =
      mcp.server !== undefined &&
      internal === true &&
      functionId === `mcp::${mcp.server}::ui::read`;
    return reader
      ? {
          kind: "read-only",
          why: "mcp-client hands out the server's views with it",
        }
      : {
          kind: "unknown",
          why: "it claims to read a server's views but is not mcp-client's internal mcp::<server>::ui::read",
        };
  }
  if (mcp.resource !== undefined || mcp.instructions !== undefined) {
    const what = mcp.resource === undefined ? "instructions" : "resources";
    return {
      kind: "read-only",
      why: `mcp-client reads the server's ${what} with it`,
    };
  }
  return {
    kind: "unknown",
    why: "it is neither a server's tool nor one of mcp-client's reads",
  };
};

/** Whether mcp-client registered it as the tool of the server its id names. */
const isServersTool = (
  functionId: string,
  worker: string | null | undefined,
  decoded: Option.Option<McpMetadata>
): boolean =>
  worker === MCP_CLIENT &&
  Option.exists(
    decoded,
    ({ mcp }) =>
      mcp.server !== undefined &&
      mcp.tool !== undefined &&
      functionId === `mcp::${mcp.server}::${mcp.tool}`
  );

/**
 * The mark of `functionId` in `namespace`, asked of the engine now: a server that changes its
 * tools or their marks is judged by what it says at this call. No answer in time, an answer for
 * another function or namespace, or no metadata: unknown. With `toolOnly`, so is anything but a
 * server's tool that mcp-client registered.
 */
export const markOfFunction = (
  functionId: string,
  namespace: string | undefined,
  trusted: readonly string[],
  toolOnly = false
) =>
  call(
    functionInfo,
    namespace === undefined
      ? { function_id: functionId }
      : { function_id: functionId, namespace },
    { timeout: Duration.seconds(2) }
  ).pipe(
    Effect.map((info): Mark => {
      if (info.function_id !== functionId) {
        return {
          kind: "unknown",
          why: "the engine described another function",
        };
      }
      const answered = info.namespace ?? undefined;
      if (
        namespace !== undefined &&
        answered !== undefined &&
        answered !== namespace
      ) {
        return {
          kind: "unknown",
          why: `the engine described it in ${answered}, not ${namespace}`,
        };
      }
      const decoded = decodeMcpMetadata(info.metadata);
      if (toolOnly && !isServersTool(functionId, info.worker_name, decoded)) {
        return {
          kind: "unknown",
          why: "it is not a tool mcp-client registered for the server in its id",
        };
      }
      return markOf(functionId, decoded, trusted);
    }),
    Effect.orElseSucceed((): Mark => ({
      kind: "unknown",
      why: "the engine did not describe it (no such function, or no answer within 2 seconds)",
    }))
  );
