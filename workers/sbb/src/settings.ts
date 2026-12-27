// What a person can change in iii while the worker runs: the language SBB's names come in, and
// how long a quote of a purchase or refund holds before it has to be asked for again.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "The language of SBB's names, and how long a quote of sbb holds.",
  schema: Schema.Struct({
    language: Schema.Literals(["de", "en", "fr", "it"])
      .annotate({
        title: "Language",
        description:
          "The language of ticket and travelcard names: de for German, en for English, fr for French or it for Italian.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("en" as const))),
    quote_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        title: "Quote valid for (minutes)",
        description: "How long a quote can be used before you need a new one.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
  }),
});
