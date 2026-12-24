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
        description: "How many passages one router::embed call carries.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(32))),
    embeddingModel: Schema.String.annotate({
      description:
        "The embedding model; empty for the provider's default. Changing it re-embeds everything.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    embeddingProvider: Schema.String.annotate({
      description:
        "The llm-router provider that embeds (openai, minilm, …); empty lets the router pick. The passages go to it.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    meaning: Schema.Boolean.annotate({
      description:
        "Search by meaning: embed every conversation through llm-router's router::embed. Off by default: the router records what it embeds in its traces, so the conversations' text would be in them.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    passageCharacters: between(300, 8000)
      .annotate({
        description:
          "How long a passage embedded for search by meaning is, in characters. Applies to conversations imported after a change.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1500))),
    readLimit: between(1, 200)
      .annotate({
        description:
          "How many messages chat-history::read returns unless asked.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(40))),
    removeAtMostPercent: between(0, 100)
      .annotate({
        title: "Most conversations one import removes (%)",
        description:
          "How much of what the index holds of a source one import may remove because the export no longer has it; one conversation always may go, unless this is 0. When it would be more, none goes, and chat-history::status says so.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
    searchLimit: between(1, 50)
      .annotate({
        description:
          "How many conversations chat-history::search returns unless asked.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
    snippetWords: between(4, 64)
      .annotate({ description: "How many words a search snippet shows." })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24))),
  }),
});

export type SettingsValue = typeof settings.schema.Type;
