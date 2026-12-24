// What a person can change in iii while the worker runs; every field has a default and a
// description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How much google-drive::files::read returns.",
  schema: Schema.Struct({
    maxChars: Schema.Int.check(
      Schema.isBetween({ maximum: 2_000_000, minimum: 1000 })
    )
      .annotate({
        title: "Text per answer (characters)",
        description:
          "How much text of a file one answer holds before the rest is cut off.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(100_000))),
  }),
});
