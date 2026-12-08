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
        description:
          "The most characters of one transcript entry that google-meet::transcript-entries::list and ::get return; longer entries are cut and marked truncated. Google allows up to 10,000 words in one entry.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5000))),
  }),
});
