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
        title: "Text per slide element (characters)",
        description:
          "How much text of each text box, shape or table a slide's description holds before the rest is cut off, with 0 leaving it all out.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.elementTextLimit))
      ),
    slideLimit: Schema.Int.check(
      Schema.isBetween({ maximum: 1000, minimum: 1 })
    )
      .annotate({
        title: "Slides per description",
        description:
          "How many slides one answer describes at most before the rest is left for a further call.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.slideLimit))),
    textLimit: Schema.Int.check(
      Schema.isBetween({ maximum: 1_000_000, minimum: 1000 })
    )
      .annotate({
        title: "Text per presentation (characters)",
        description:
          "How much text of a presentation, speaker notes included, one answer holds before the rest is left for a further call.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.textLimit))),
  }),
});
