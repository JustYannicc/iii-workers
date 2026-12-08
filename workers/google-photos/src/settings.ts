// What a person can change in iii while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How google-photos reads from Google.",
  schema: Schema.Struct({
    batchConcurrency: Schema.Int.check(
      Schema.isBetween({ maximum: 50, minimum: 1 })
    )
      .annotate({
        description:
          "How many items google-photos::library-items::batch-get reads from Google at once. Each item is one request against the project's Library quota.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
  }),
});
