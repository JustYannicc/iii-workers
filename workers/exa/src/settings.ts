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
    answerModel: withDefault(
      AnswerModel.annotate({
        title: "Answer model",
        description:
          "Choose what writes an answer when a call does not say: exa is quicker and cheaper, while exa-pro searches more widely.",
      }),
      "exa"
    ),
    pagesMost: withDefault(
      resultCount.annotate({
        title: "Most pages per call",
        description:
          "Refuse calls that ask for more search results or pages than this, since Exa charges for every page read and every search result past 10.",
      }),
      10
    ),
    pageCharacters: withDefault(
      characters.annotate({
        title: "Text per page (characters)",
        description:
          "How much text of each page a call that reads pages gets before the rest is cut off.",
      }),
      20_000
    ),
    results: withDefault(
      resultCount.annotate({
        title: "Search results",
        description:
          "How many pages a search returns when a call does not say, with Exa charging extra for each one past 10.",
      }),
      10
    ),
    searchContents: withDefault(
      Contents.annotate({
        title: "Text with search results",
        description:
          "Choose what each search result carries besides its title and address: none adds nothing, highlights the passages that fit best, and text the page's text.",
      }),
      "highlights"
    ),
    searchTextCharacters: withDefault(
      characters.annotate({
        title: "Text per search result (characters)",
        description:
          "How much text of each search result is returned before the rest is cut off, when a search asks for text.",
      }),
      4000
    ),
    searchType: withDefault(
      SearchType.annotate({
        title: "Search type",
        description:
          "Choose how a search works: lite is the cheapest and fastest, auto balances quality and speed, while deep-lite and deep cost more, take several steps and also write a summary.",
      }),
      "auto"
    ),
  }),
  // A call in the worker's first seconds must not run on a limit a person lowered.
  wait: "10 seconds",
});

export type ExaSettings = typeof settings.schema.Type;
