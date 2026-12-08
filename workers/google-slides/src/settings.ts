// What a person can change in iii while the worker runs: how much of a presentation one answer
// carries. Every field needs a default and a description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

/** What the worker runs on until a person changes it. */
export const DEFAULTS = {
  elementTextLimit: 200,
  slideLimit: 50,
  textLimit: 100_000,
} as const;

export const settings = defineSettings({
  description: "How much of a presentation one Google Slides answer carries.",
  schema: Schema.Struct({
    elementTextLimit: Schema.Int.check(
      Schema.isBetween({ maximum: 10_000, minimum: 0 })
    )
      .annotate({
        description:
          "Most characters of each element's text that google-slides::presentations::get and google-slides::pages::get show; google-slides::presentations::read is held to textLimit instead.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.elementTextLimit))
      ),
    slideLimit: Schema.Int.check(
      Schema.isBetween({ maximum: 1000, minimum: 1 })
    )
      .annotate({
        description:
          "Most slides google-slides::presentations::get describes; the rest are counted, and google-slides::pages::get reads them one at a time.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.slideLimit))),
    textLimit: Schema.Int.check(
      Schema.isBetween({ maximum: 1_000_000, minimum: 1000 })
    )
      .annotate({
        description:
          "Most characters of text, speaker notes included, that google-slides::presentations::read answers.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.textLimit))),
  }),
});
