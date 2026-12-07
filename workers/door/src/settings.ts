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
        description:
          "How long a tool call through the door may take, in seconds.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    closedApps: Schema.Array(Schema.String)
      .annotate({
        description:
          "Apps (worker names) the door does not offer, such as an imported app whose views are someone else's code.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    origins: Schema.Array(Schema.String)
      .annotate({
        description:
          "Origins of web pages, besides this machine's own (localhost and 127.0.0.1 on any port), that may use the door from a browser.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  }),
});
