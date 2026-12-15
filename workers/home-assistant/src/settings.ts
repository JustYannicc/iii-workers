// What a person can change in iii while the worker runs, with `configuration::set`. Where Home
// Assistant is, and its token, are not among them: they belong to a Connect account, so nobody
// who can change a setting can point the token at another host.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How long a call waits for Home Assistant.",
  schema: Schema.Struct({
    timeoutSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 120, minimum: 1 })
    )
      .annotate({
        title: "Connection timeout (seconds)",
        description:
          "Stop waiting if Home Assistant takes longer than this to connect and answer.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
  }),
});

export type Settings = typeof settings.schema.Type;
