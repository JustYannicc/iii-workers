// What a person can change in iii while the worker runs: how much of a document one answer
// carries. The rest of a document follows through next_index.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const chars = (description: string) =>
  Schema.Int.check(Schema.isBetween({ maximum: 2_000_000, minimum: 1000 }))
    .annotate({ description })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(100_000)));

export const settings = defineSettings({
  description:
    "How much of a Google Doc one answer of google-docs::documents::get or google-docs::documents::text carries. The rest follows through next_index.",
  schema: Schema.Struct({
    getMaxChars: chars(
      "Characters of Google's document JSON one google-docs::documents::get answer carries."
    ),
    textMaxChars: chars(
      "Characters of text one google-docs::documents::text answer carries."
    ),
  }),
});

export type GoogleDocsSettings = typeof settings.schema.Type;
