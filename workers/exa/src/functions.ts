/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The handlers: each is one request through connect, decoded with Exa's own answer shape and
// turned into the contract's. What a caller leaves out comes from the settings.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { answer, readPages, search, TooManyPages } from "./contracts.ts";
import type { Page } from "./contracts.ts";
import { exa } from "./service.ts";
import { settings } from "./settings.ts";
import type { Contents } from "./settings.ts";

// Exa's answers, with only what the contracts use. Exa writes null for some fields it lacks.
const maybe = Schema.optionalKey(Schema.NullOr(Schema.String));
const ExaPage = Schema.Struct({
  author: maybe,
  highlights: Schema.optionalKey(Schema.Array(Schema.String)),
  publishedDate: maybe,
  text: Schema.optionalKey(Schema.String),
  title: maybe,
  url: Schema.String,
});
const ExaCost = Schema.optionalKey(
  Schema.Struct({ total: Schema.optionalKey(Schema.Finite) })
);
const SearchAnswer = Schema.Struct({
  costDollars: ExaCost,
  output: Schema.optionalKey(
    Schema.Struct({ content: Schema.optionalKey(Schema.Unknown) })
  ),
  results: Schema.Array(ExaPage),
});
const AnswerAnswer = Schema.Struct({
  answer: Schema.String,
  citations: Schema.optionalKey(Schema.Array(ExaPage)),
  costDollars: ExaCost,
});
const ContentsAnswer = Schema.Struct({
  costDollars: ExaCost,
  results: Schema.optionalKey(Schema.Array(ExaPage)),
  statuses: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        error: Schema.optionalKey(
          Schema.NullOr(
            Schema.Struct({
              httpStatusCode: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
              tag: Schema.optionalKey(Schema.String),
            })
          )
        ),
        id: Schema.String,
        status: Schema.String,
      })
    )
  ),
});

type ExaPage = typeof ExaPage.Type;

/** The field when it has a value, and nothing when Exa left it out or wrote null. */
const some = <K extends string, V>(
  key: K,
  value: V | null | undefined
): Partial<Record<K, V>> =>
  value === null || value === undefined
    ? {}
    : // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a computed key widens to string; it is K
      ({ [key]: value } as Partial<Record<K, V>>);

const pageOf = (found: ExaPage, budget: number | undefined): Page => ({
  ...some(
    "text_possibly_cut_off",
    budget !== undefined &&
      found.text !== undefined &&
      found.text.length >= budget
      ? (true as const)
      : undefined
  ),
  ...some("author", found.author),
  ...some("highlights", found.highlights),
  ...some("published", found.publishedDate),
  ...some("text", found.text),
  ...some("title", found.title),
  url: found.url,
});

type ExaStatus = NonNullable<typeof ContentsAnswer.Type.statuses>[number];

/** Why Exa could not give a page: its tag, and the status the page answered Exa with. */
const reasonOf = (error: ExaStatus["error"]) => {
  const parts = [
    error?.tag,
    typeof error?.httpStatusCode === "number"
      ? `HTTP ${error.httpStatusCode}`
      : undefined,
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? "no reason given" : parts.join(", ");
};

/** A day alone as its first moment in UTC, as Exa's date-time fields want it. */
const momentOf = (day: string | undefined) =>
  day === undefined || day.includes("T") ? day : `${day}T00:00:00.000Z`;

// What a search asks Exa to put on each result, by the contract's word for it.
const contentsOf = (contents: typeof Contents.Type, maxCharacters: number) =>
  ({
    highlights: { highlights: true },
    none: { highlights: false, text: false },
    text: { text: { maxCharacters } },
  })[contents];

/** Fail with `TooManyPages` when a call asks for more pages than the settings allow. */
const atMost = (asked: number, most: number) =>
  asked > most
    ? Effect.fail(new TooManyPages({ asked, most }))
    : Effect.succeed(asked);

export const searchLive = implement(search, (input) =>
  Effect.gen(function* searchHandler() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const type = input.type ?? current.searchType;
    const contents = input.contents ?? current.searchContents;
    const budget = input.max_characters ?? current.searchTextCharacters;
    const results = yield* atMost(
      input.results ?? Math.min(current.results, current.pagesMost),
      current.pagesMost
    );
    const found = yield* exa
      .send({
        account: input.account,
        body: given({
          category: input.category,
          contents: contentsOf(contents, budget),
          endPublishedDate: momentOf(input.published_before),
          excludeDomains: input.exclude_domains,
          includeDomains: input.include_domains,
          numResults: results,
          query: input.query,
          startPublishedDate: momentOf(input.published_after),
          type,
          userLocation: input.location,
        }),
        method: "POST",
        path: "/search",
        reads: true,
      })
      .pipe(exa.as(SearchAnswer));
    const synthesis = found.output?.content;
    const cost = found.costDollars?.total;
    log.set({
      search: {
        contents,
        cost_dollars: cost,
        query: input.query,
        results: found.results.length,
        type,
      },
    });
    return {
      ...some("cost_dollars", cost),
      more: found.results.length >= results,
      results: found.results.map((page) =>
        pageOf(page, contents === "text" ? budget : undefined)
      ),
      ...some(
        "synthesis",
        typeof synthesis === "string" ? synthesis : undefined
      ),
    };
  })
);

export const answerLive = implement(answer, (input) =>
  Effect.gen(function* answerHandler() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const model = input.model ?? current.answerModel;
    const found = yield* exa
      .send({
        account: input.account,
        body: given({
          model,
          query: input.query,
          systemPrompt: input.instructions,
          userLocation: input.location,
        }),
        method: "POST",
        path: "/answer",
        reads: true,
      })
      .pipe(exa.as(AnswerAnswer));
    const citations = (found.citations ?? []).map(
      ({ author, publishedDate, title, url }) => ({
        ...some("author", author),
        ...some("published", publishedDate),
        ...some("title", title),
        url,
      })
    );
    const cost = found.costDollars?.total;
    log.set({
      answer: {
        citations: citations.length,
        cost_dollars: cost,
        model,
        query: input.query,
      },
    });
    return {
      answer: found.answer,
      citations,
      ...some("cost_dollars", cost),
    };
  })
);

export const readPagesLive = implement(readPages, (input) =>
  Effect.gen(function* readPagesHandler() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    yield* atMost(input.urls.length, current.pagesMost);
    const maxCharacters = input.max_characters ?? current.pageCharacters;
    const found = yield* exa
      .send({
        account: input.account,
        body: {
          // -1: Exa's stored copy only. Fetching a page as it is now is reader::read's job.
          maxAgeHours: -1,
          text: {
            maxCharacters,
          },
          urls: input.urls,
        },
        method: "POST",
        path: "/contents",
        reads: true,
      })
      .pipe(exa.as(ContentsAnswer));
    const statuses = found.statuses ?? [];
    const missed = statuses
      .filter(({ status }) => status !== "success")
      .map(({ error, id }) => ({ reason: reasonOf(error), url: id }));
    const pages = (found.results ?? []).map((page) =>
      pageOf(page, maxCharacters)
    );
    const cost = found.costDollars?.total;
    log.set({
      pages: {
        asked: input.urls.length,
        cost_dollars: cost,
        missed: missed.length,
        read: pages.length,
      },
    });
    return { ...some("cost_dollars", cost), missed, pages };
  })
);
