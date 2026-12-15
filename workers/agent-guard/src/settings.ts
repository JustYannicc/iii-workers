// What agents may not call, and in mode default_deny what decides the rest. A person changes these
// in iii while the worker runs; the next call an agent makes is checked against them.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import defaultDeny from "./default-deny.json" with { type: "json" };

/**
 * The functions an agent on a stock iii engine can use to reach secrets, a shell on the host, the
 * host's files or the engine itself, by another worker's hand. Each glob comes with why, in
 * `default-deny.json`, so whatever compares a deployment's list against this one reads data, not
 * code.
 */
export const DEFAULT_DENY: readonly string[] = defaultDeny.map(
  (entry) => entry.glob
);

/**
 * The functions an agent may call only when they are marked read-only where they come from: an
 * MCP server's tools through mcp-client, whose server marks each one or not (`readOnlyHint`).
 * A server's tools change without anyone here naming them, so they are judged by the mark.
 */
export const DEFAULT_READ_ONLY_ONLY: readonly string[] = ["mcp::*"];

const ids = (title: string, description: string) =>
  Schema.Array(Schema.String)
    .annotate({ description, title })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed<readonly string[]>([])));

export const settings = defineSettings({
  description:
    "Choose which functions agents can call and when a person must approve each call.",
  sections: [
    { title: "Access rules", fields: ["mode", "deny"] },
    {
      title: "Read-only checks",
      fields: ["readOnlyOnly", "trustedMcpServers"],
    },
    {
      title: "Rules for default_deny mode",
      fields: ["reviewedWorkers", "reads", "asks"],
    },
  ],
  schema: Schema.Struct({
    deny: Schema.Array(Schema.String)
      .annotate({
        title: "Always block",
        description:
          "Block matching functions before checking any other rule, using * for any text and namespace/pattern for one namespace.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_DENY))),
    readOnlyOnly: Schema.Array(Schema.String)
      .annotate({
        title: "Require a read-only mark",
        description:
          "Block matching functions if the read-only mark is missing or cannot be verified, even if another rule would allow them.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_READ_ONLY_ONLY))
      ),
    trustedMcpServers: Schema.Array(Schema.String)
      .annotate({
        title: "Trusted MCP servers",
        description:
          "Only trust read-only marks on tools from the MCP servers named here, leaving the list empty to trust none.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed<readonly string[]>([]))
      ),
    mode: Schema.Literals(["list", "default_deny"])
      .annotate({
        title: "Access mode",
        description:
          "list allows calls that pass the blocking and read-only checks, while default_deny also requires permission from your Agent Guard choices, the lists below or a reviewed worker’s marks.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("list" as const))),
    reviewedWorkers: ids(
      "Reviewed workers",
      "Trust how these workers classify their functions for agents, using name@version to trust only one version."
    ),
    reads: ids(
      "Functions allowed as reads",
      "Treat an exact function ID or namespace/ID as a read unless it also needs approval or you chose otherwise on the Agent Guard page."
    ),
    asks: ids(
      "Functions that need approval",
      "Unless your Agent Guard choice overrides this list, calls to these IDs are blocked unless the approval gate is set to ask you every time."
    ),
  }),
});
