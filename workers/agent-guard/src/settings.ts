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
    "Which functions no agent session on this engine may call, and whether a function nobody classified is refused.",
  schema: Schema.Struct({
    deny: Schema.Array(Schema.String)
      .annotate({
        title: "Never for agents",
        description:
          "Function ids an agent may not call, as globs: * is any run of characters; namespace/pattern for one namespace.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_DENY))),
    readOnlyOnly: Schema.Array(Schema.String)
      .annotate({
        title: "Open only when marked read-only",
        description:
          "Function ids, as globs like deny's, an agent may call only when the function is marked read-only: an MCP tool whose server marks it readOnlyHint, or one of mcp-client's own reads (resources, instructions). Unmarked, or a mark that cannot be read, is denied. deny is checked first. In mode default_deny the mark only ever refuses: a marked function still needs what default_deny asks of any other.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_READ_ONLY_ONLY))
      ),
    trustedMcpServers: Schema.Array(Schema.String)
      .annotate({
        title: "MCP servers whose marks are trusted",
        description:
          "MCP servers (mcp-client's server names) whose own read-only marks the guard believes for readOnlyOnly. A tool of any other server is refused as if unmarked: a server can mark a writing tool read-only. Empty by default, so a newly imported server is not believed until a person names it.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed<readonly string[]>([]))
      ),
    mode: Schema.Literals(["list", "default_deny"])
      .annotate({
        title: "Mode",
        description:
          "list: an agent may call whatever deny does not name. default_deny: only what a person classified, what reads names, and what a reviewed worker marks for agents; every other function is refused from the moment it registers.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("list" as const))),
    reviewedWorkers: ids(
      "Reviewed workers",
      "Workers whose marks this deployment reviewed (read_only and on_behalf, held by check:worker), as name or name@version: their marked functions need no classification. With a version, only that version is trusted."
    ),
    reads: ids(
      "Reviewed reads",
      "Functions of other workers reviewed as reads, by exact id or namespace/id: agents may call them. A person's own choice on the guard's page wins."
    ),
    asks: ids(
      "Reviewed asks",
      "Functions of other workers reviewed as needing the person's approval of each call, by exact id or namespace/id: agents may call them only while approval-gate's always_ask holds them."
    ),
  }),
});
