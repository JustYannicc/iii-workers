// What a person can change in iii while the worker runs: what a call gets when it does not say.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const SearchType = Schema.Literals([
  "auto",
  "lite",
  "deep-lite",
  "deep",
]).annotate({
  description:
    "auto balances quality and speed; lite is the cheapest and fastest; deep-lite and deep search in several steps and also write a synthesis. deep can take longer than connect waits (30 seconds).",
});

export const Contents = Schema.Literals([
  "none",
  "highlights",
  "text",
]).annotate({
  description:
    "What each result carries besides its title and address: nothing, the passages most relevant to the query, or the page's text.",
});

export const AnswerModel = Schema.Literals(["exa", "exa-pro"]).annotate({
  description: "exa is quicker and cheaper; exa-pro searches more widely.",
});

/** Characters of text per page or result. */
export const characters = Schema.Int.check(
  Schema.isBetween({ maximum: 1_000_000, minimum: 100 })
);
/** How many pages one call takes; Exa's public limit is 100. */
export const resultCount = Schema.Int.check(
  Schema.isBetween({ maximum: 100, minimum: 1 })
);

export const settings = defineSettings({
  description:
    "What exa::web::search, exa::web::answer and exa::pages::read do when the caller does not say, and the most pages one call may ask for.",
  schema: Schema.Struct({
    answerModel: withDefault(AnswerModel, "exa"),
    pagesMost: withDefault(
      resultCount.annotate({
        description:
          "The most pages one call may ask for, as search results or as pages to read. Exa charges for each, so a call asking more is refused before Exa is called.",
        title: "Most pages per call",
      }),
      10
    ),
    pageCharacters: withDefault(
      characters.annotate({
        description:
          "Most characters of text exa::pages::read returns per page.",
      }),
      20_000
    ),
    results: withDefault(
      resultCount.annotate({
        description:
          "How many results a search returns when the call does not say, never more than Most pages per call.",
      }),
      10
    ),
    searchContents: withDefault(Contents, "highlights"),
    searchTextCharacters: withDefault(
      characters.annotate({
        description:
          "Most characters of text per result when a search asks for text.",
      }),
      4000
    ),
    searchType: withDefault(SearchType, "auto"),
  }),
  // A call in the worker's first seconds must not run on a limit a person lowered.
  wait: "10 seconds",
});

export type ExaSettings = typeof settings.schema.Type;
