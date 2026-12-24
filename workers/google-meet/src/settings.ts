// What a person can change in iii while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How google-meet reads transcripts.",
  schema: Schema.Struct({
    entryTextLimit: Schema.Int.check(
      Schema.isBetween({ maximum: 100_000, minimum: 100 })
    )
      .annotate({
        title: "Text per transcript entry (characters)",
        description:
          "How much text of each transcript entry an answer holds before the rest is cut off.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5000))),
  }),
});
