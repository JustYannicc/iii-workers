// What a person can change in iii while the worker runs: how much of a document one answer
// carries. The rest of a document follows through next_index.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const chars = (title: string, description: string) =>
  Schema.Int.check(Schema.isBetween({ maximum: 2_000_000, minimum: 1000 }))
    .annotate({ title, description })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(100_000)));

export const settings = defineSettings({
  description:
    "How much of a Google Doc one answer of google-docs::documents::get or google-docs::documents::text carries. The rest follows through next_index.",
  schema: Schema.Struct({
    getMaxChars: chars(
      "Document structure per answer (characters)",
      "How much of a document's structure, comments or suggestions one answer holds before the rest is left for a further call."
    ),
    textMaxChars: chars(
      "Text per answer (characters)",
      "How much text of a document, its search matches or its Markdown export one answer holds before the rest is cut off."
    ),
  }),
});

export type GoogleDocsSettings = typeof settings.schema.Type;
