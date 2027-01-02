/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Exa key; without it the default one is used. None of them
// changes anything at Exa, but each one spends the team's credits.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { exa } from "./service.ts";
import {
  AnswerModel,
  characters,
  Contents,
  resultCount,
  SearchType,
} from "./settings.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any Exa function can fail with. The first two say what a person has to do. */
export const { Failure } = exa;
const { account } = exa;

/** A call asks for more pages than the `pagesMost` setting allows. Nothing was sent or spent. */
export class TooManyPages extends Schema.TaggedError<TooManyPages>()(
  "TooManyPages",
  {
    asked: Schema.Int,
    // A caller gets a failure's fields and not its message, so what to do is a field.
    how: Schema.tag(
      "A search: ask for at most `most` results; to find others, change the query, since repeating a search brings the same ones. Pages to read: split `urls` into calls of at most `most` each."
    ),
    most: Schema.Int,
  }
) {
  override get message() {
    return `One call may ask for at most ${this.most} pages (the pagesMost setting); this asks for ${this.asked}. ${this.how}`;
  }
}

/** What a call that is charged by the page can fail with. */
const Costly = Schema.Union([...Failure.members, TooManyPages]);
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

const Url = Schema.String.check(
  Schema.isPattern(/^https?:\/\/\S+$/u),
  Schema.isMaxLength(2048)
);
const Domains = Schema.Array(Schema.NonEmptyString).check(
  Schema.isMaxLength(1200)
);
// A day, or a moment with its offset. A day alone is sent as its first moment in UTC.
const Day = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/u
  )
);
const Category = Schema.Literals([
  "company",
  "people",
  "news",
  "publication",
  "personal site",
  "financial report",
]);
/** The categories that refuse published dates (Exa answers them with HTTP 400). */
const NO_DATES: ReadonlySet<typeof Category.Type> = new Set([
  "company",
  "people",
]);

const Country = Schema.String.check(Schema.isPattern(/^[A-Z]{2}$/u));
const Cost = Schema.Finite.annotate({
  description: "What Exa says the call cost, in US dollars. An estimate.",
});

/** One page as Exa describes it, with the fields this worker stands behind. */
export const Page = Schema.Struct({
  text_possibly_cut_off: Schema.optionalKey(Schema.Literal(true)),
  author: Schema.optionalKey(Schema.String),
  highlights: optional(
    Schema.Array(Schema.String),
    "The passages most relevant to the query."
  ),
  published: optional(
    Schema.String,
    "When the page was published, as Exa estimates it."
  ),
  text: optional(
    Schema.String,
    "The page's text, cut at the characters asked for."
  ),
  title: Schema.optionalKey(Schema.String),
  url: Schema.String,
});
export type Page = typeof Page.Type;

export const search = defineFunction({
  title: "Search the web by meaning",
  description:
    "Searches the web with Exa, by meaning rather than keywords, and returns the matching pages, each with the passages that answer the query, its text, or neither (contents). more means further results may exist. text_possibly_cut_off marks text at the character limit. Use it to find pages; to read a page whose address you already have, use web::fetch with format markdown and offset 0 (the reader's skill says when reader::read reads it instead).",
  error: Costly,
  id: "exa::web::search",
  input: Schema.Struct({
    account,
    category: optional(
      Category,
      "Look only for this kind of page. company and people take no published dates, and people takes no exclude_domains."
    ),
    contents: Schema.optionalKey(Contents),
    exclude_domains: optional(
      Domains,
      "Leave out pages from these sites, such as example.com or example.com/blog."
    ),
    include_domains: optional(
      Domains,
      "Only pages from these sites, such as example.com or example.com/docs."
    ),
    location: optional(
      Country,
      "The country the results are for, as a two-letter code such as CH."
    ),
    max_characters: optional(
      characters,
      "Most characters of text per result, when contents is text."
    ),
    published_after: optional(
      Day,
      "Only pages published after this day, such as 2026-01-31."
    ),
    published_before: optional(
      Day,
      "Only pages published before this day, such as 2026-12-31."
    ),
    query: Schema.NonEmptyString.annotate({
      description:
        "What to find, written as a description of the page you want, such as 'blog posts comparing vector databases'.",
    }),
    results: optional(
      resultCount,
      "How many pages to return, never above the pagesMost setting."
    ),
    type: Schema.optionalKey(SearchType),
  }).check(
    Schema.makeFilter((input) => {
      if (input.category === undefined || !NO_DATES.has(input.category)) {
        return true;
      }
      if (
        input.published_after !== undefined ||
        input.published_before !== undefined
      ) {
        return `Exa refuses published dates with the category ${input.category}`;
      }
      return input.category === "people" && input.exclude_domains !== undefined
        ? "Exa refuses exclude_domains with the category people"
        : true;
    })
  ),
  output: Schema.Struct({
    cost_dollars: Schema.optionalKey(Cost),
    more: Schema.Boolean,
    results: Schema.Array(Page),
    synthesis: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "What deep-lite and deep searches write from the pages they found.",
      })
    ),
  }),
  readOnly: true,
});

/** A page an answer is drawn from. */
export const Citation = Schema.Struct({
  author: Schema.optionalKey(Schema.String),
  published: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  url: Schema.String,
});

export const answer = defineFunction({
  title: "Answer a question from the web",
  description:
    "Answers a question from a web search with Exa, and names the pages the answer is drawn from.",
  error: Failure,
  id: "exa::web::answer",
  input: Schema.Struct({
    account,
    instructions: optional(
      Schema.NonEmptyString,
      "How to answer: which sources to prefer, how long, in what form."
    ),
    location: optional(
      Country,
      "The country the answer is for, as a two-letter code such as CH."
    ),
    model: Schema.optionalKey(AnswerModel),
    query: Schema.NonEmptyString.annotate({
      description: "The question.",
    }),
  }),
  output: Schema.Struct({
    answer: Schema.String,
    citations: Schema.Array(Citation),
    cost_dollars: Schema.optionalKey(Cost),
  }),
  readOnly: true,
});

/** A page Exa could not give, and why. */
export const Missed = Schema.Struct({
  reason: Schema.String,
  url: Schema.String,
});

export const readPages = defineFunction({
  title: "Read a page",
  description:
    "Deprecated: a second way to read a link; read one with web::fetch, and for the text of what a search found, ask the search for it. The text of several pages at once from Exa's stored copy of the web. Nothing fetches the sites themselves, so it reads pages that block automated visitors, at the age Exa last saw them; a page Exa never stored is listed as missed. text_possibly_cut_off marks text that may continue past the character limit. To read a page as it is now, use web::fetch with format markdown and offset 0, or reader::read as the reader's skill says.",
  error: Costly,
  id: "exa::pages::read",
  input: Schema.Struct({
    account,
    max_characters: optional(characters, "Most characters of text per page."),
    urls: Schema.Array(Url)
      .check(Schema.isMinLength(1), Schema.isMaxLength(100))
      .annotate({
        description: "The pages, never more than the pagesMost setting.",
      }),
  }),
  output: Schema.Struct({
    cost_dollars: Schema.optionalKey(Cost),
    missed: Schema.Array(Missed),
    pages: Schema.Array(Page),
  }),
  readOnly: true,
});
