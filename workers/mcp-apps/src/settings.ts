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
        title: "Request timeout (seconds)",
        description:
          "How long one request may take, checks included, before calls not yet started are refused and a running one is no longer waited for, although it may still finish and change something.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
    hookTimeoutSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        title: "Hook timeout (seconds)",
        description:
          "How long agent-guard and approval-gate may each take to answer before a call is refused, within the time left for the whole request.",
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
        "The name iii's mcp-client worker runs under, since with a wrong name tools of MCP servers you have not opened can be offered all together.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("mcp-client"))),
    openServers: Schema.Array(Schema.String)
      .annotate({
        title: "Open MCP servers",
        description:
          "Let MCP hosts reach these MCP servers, by their names in mcp-client, trusting each server's own code and its read-only marks to decide what its views may call.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    origins: Schema.Array(Schema.String)
      .annotate({
        title: "Browser origins",
        description:
          "Let pages from these origins reach your apps from a browser, each written like https://example.com without a path, but never add a view's sandbox origin, since that view could then call any app.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  }),
});
