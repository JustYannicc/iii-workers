// What a person can change in iii while the door runs. Every field needs a default and a
// description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Which apps the door offers to MCP hosts, and to whom.",
  schema: Schema.Struct({
    callTimeoutSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 600, minimum: 1 })
    )
      .annotate({
        title: "Call timeout (seconds)",
        description:
          "How long a tool call through the door may take, in seconds. A call held for a person in approval-gate first waits up to this long for the decision. Keep it below the http worker's own request limit (30 s by default), or the MCP host is told the request timed out while a held call may still be allowed and run.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
    hookTimeoutSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        title: "Hook timeout (seconds)",
        description:
          "How long agent-guard and approval-gate may each take to answer before a tool call through the door is refused, in seconds.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    closedApps: Schema.Array(Schema.String)
      .annotate({
        title: "Closed apps",
        description:
          "Apps (worker names) the door does not offer, such as an imported app whose views are someone else's code.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    mcpClient: Schema.String.annotate({
      title: "mcp-client worker",
      description:
        "The name of iii's mcp-client worker, whose servers the door offers at mcp::<server>.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("mcp-client"))),
    openServers: Schema.Array(Schema.String)
      .annotate({
        title: "Open MCP servers",
        description:
          "MCP servers reached through mcp-client (their names in it) that the door offers at mcp::<server>. A server's views are its own code, and its read-only marks decide what they may call, so none has an address until a person names it here.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    origins: Schema.Array(Schema.String)
      .annotate({
        title: "Browser origins",
        description:
          "Origins of web pages that may use the door from a browser, such as an MCP host's own page. Never a view's sandbox origin. Hosts that call from their own process need none.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  }),
});
