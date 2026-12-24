// What a person can change in iii while the worker runs, with `configuration::set`. Where the
// index lives is the host's business, not a setting: see host.ts.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum }));

export const settings = defineSettings({
  description:
    "How chat-history searches, reads and embeds past conversations.",
  schema: Schema.Struct({
    embedBatch: between(1, 256)
      .annotate({
        description:
          "How many pieces of your conversations one request to the AI provider holds when preparing search by meaning.",
        title: "Passages per request",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(32))),
    embeddingModel: Schema.String.annotate({
      description:
        "The model used for search by meaning, or empty for the provider's default, with every change sending all your conversations to it again.",
      title: "Model for search by meaning",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    embeddingProvider: Schema.String.annotate({
      description:
        "The AI provider that receives all your conversations for search by meaning, such as openai, or empty to let iii choose, with every change sending them all again.",
      title: "Provider for search by meaning",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    meaning: Schema.Boolean.annotate({
      description:
        "Find conversations by meaning and not only by words, which sends all your conversations and searches to an AI provider and leaves their text in iii's traces.",
      title: "Search by meaning",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    passageCharacters: between(300, 8000)
      .annotate({
        description:
          "How much text each piece of a conversation holds for search by meaning, applied only to conversations that are new or changed at the next import.",
        title: "Passage length (characters)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1500))),
    readLimit: between(1, 200)
      .annotate({
        description:
          "How many messages of a conversation are returned at once when a call does not say.",
        title: "Messages per read",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(40))),
    removeAtMostPercent: between(0, 100)
      .annotate({
        title: "Largest deletion per import (%)",
        description:
          "The largest share of an assistant's conversations one import may delete because the export no longer has them, where an import that would delete more deletes none and 0 never deletes any.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
    searchLimit: between(1, 50)
      .annotate({
        description:
          "How many conversations a search returns when a call does not say.",
        title: "Search results",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
    snippetWords: between(4, 64)
      .annotate({
        description:
          "How many words around the match each search result shows, except for results found only by meaning.",
        title: "Snippet length (words)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24))),
  }),
});

export type SettingsValue = typeof settings.schema.Type;
