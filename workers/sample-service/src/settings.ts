// Every setting has a default, a label and a sentence for the console.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Choose how to check for changes and deliver them.",
  schema: Schema.Struct({
    poll_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 3600, minimum: 10 })
    )
      .annotate({
        title: "Check interval (seconds)",
        description:
          "How often to check for changed items while someone is listening.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    due_limit: Schema.Int.check(
      Schema.isBetween({ maximum: 100_000, minimum: 1 })
    )
      .annotate({
        title: "Waiting changes",
        description:
          "Pause new checks when this many changes are waiting for delivery.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    event_attempts: Schema.Int.check(
      Schema.isBetween({ maximum: 100, minimum: 1 })
    )
      .annotate({
        title: "Delivery attempts",
        description:
          "Stop retrying a change after this many attempts with an uncertain result.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
  }),
});
