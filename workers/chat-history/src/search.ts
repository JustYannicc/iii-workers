// chat-history::search: words through SQLite's full-text index, meaning through the stored
// vectors, the two ranked together by reciprocal rank fusion (each list's rank counts, not its
// scores, so the two scales never need calibrating). The query itself never goes on the wide
// event: only how it was searched and how much came back.
import { Effect } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  MEANING_OFF,
  MeaningUnavailable,
  NoWords,
  search,
} from "./contracts.ts";
import type { Hit, Retrieval, SearchMode } from "./contracts.ts";
import { embedTexts, wantedModel } from "./embedder.ts";
import { Index } from "./host.ts";
import { settings } from "./settings.ts";
import type { SettingsValue } from "./settings.ts";
import { filterOf, info, iso } from "./shapes.ts";
import type { Store } from "./store.ts";
import type { Filter } from "./tables.ts";
import type { MeaningHit } from "./vectors.ts";
import { matchExpression } from "./words.ts";
import type { TextHit, TextSearch } from "./words.ts";

interface Ask extends TextSearch {
  readonly query: string;
  readonly mode: SearchMode;
  readonly filter: Filter;
  readonly limit: number;
  readonly value: SettingsValue;
  readonly store: Store;
  /** Says what was searched differently from what was asked. */
  readonly note: (text: string) => void;
}

/** Every word first; any word when no conversation holds them all. Null when not asked. */
const byWords = (ask: Ask) =>
  Effect.gen(function* words() {
    if (ask.mode === "meaning") {
      return null;
    }
    const all = matchExpression(ask.query, "and");
    if (all === null) {
      if (ask.mode === "words") {
        return yield* new NoWords({ mode: "words" });
      }
      ask.note("The query has no word to search for by words.");
      return null;
    }
    const hits = ask.store.searchText(all, ask);
    const any = matchExpression(ask.query, "or");
    if (hits.length > 0 || any === null || any === all) {
      return { expression: all, hits };
    }
    const some = ask.store.searchText(any, ask);
    if (some.length > 0) {
      ask.note(
        "No single message or title holds every word; these hold some of them."
      );
    }
    return { expression: any, hits: some };
  });

const nearest = (ask: Ask) => {
  const { store, value } = ask;
  if (!value.meaning) {
    return Effect.fail(
      new MeaningUnavailable({ category: "meaning_off", reason: MEANING_OFF })
    );
  }
  const model = store.currentModel(wantedModel(value));
  if (model === null) {
    return Effect.fail(
      new MeaningUnavailable({
        category: "model_missing",
        reason: "nothing is embedded with the current provider and model yet",
      })
    );
  }
  return embedTexts([ask.query], value).pipe(
    Effect.flatMap((reply) =>
      reply.model === model
        ? Effect.succeed(reply.embeddings[0] ?? [])
        : Effect.fail(
            new MeaningUnavailable({
              category: "model_mismatch",
              reason: `the router now embeds with ${reply.model} while the index is in ${model}; name the provider and model in the settings (embeddingProvider, embeddingModel) to embed again in one`,
            })
          )
    ),
    Effect.map((vector) =>
      store.searchMeaning(model, vector, ask.filter, ask.limit)
    )
  );
};

/** Closest in meaning. Asked for both, a failure leaves the words alone. Null when not asked. */
const byMeaning = (ask: Ask) =>
  Effect.gen(function* meaning() {
    if (ask.mode === "words") {
      return null;
    }
    if (ask.mode === "meaning") {
      return yield* nearest(ask);
    }
    const tried = yield* Effect.result(nearest(ask));
    if (tried._tag === "Success") {
      return tried.success;
    }
    ask.note(`${tried.failure.message}; searched by words.`);
    return null;
  });

/** Ranks of each key in each list, fused: 1 / (60 + rank) summed over the lists it is in. */
const fuse = (lists: readonly (readonly number[])[]) => {
  const scores = new Map<number, number>();
  for (const list of lists) {
    for (const [rank, key] of list.entries()) {
      scores.set(key, (scores.get(key) ?? 0) + 1 / (60 + rank + 1));
    }
  }
  return [...scores.entries()]
    .toSorted((a, b) => b[1] - a[1])
    .map(([key]) => key);
};

const PASSAGE_SNIPPET = 300;

/** The furthest a page may start: `offset`'s maximum in the contract. */
export const MAX_OFFSET = 500;

/** How deep each list is ranked, the same for every page: past the last page's end. */
const SEARCH_DEPTH = MAX_OFFSET + 51;

const matchedBy = (
  word: TextHit | undefined,
  close: MeaningHit | undefined,
  inMessage: boolean
) => {
  const how: Hit["matchedBy"][number][] = [];
  if (word?.inTitle === true) {
    how.push("title");
  }
  if (word !== undefined && inMessage) {
    how.push("words");
  }
  if (close !== undefined) {
    how.push("meaning");
  }
  return how;
};

/** One page of the fused ranking, and whether more follow it. */
const hitsOf = (
  store: Store,
  found: {
    readonly expression: string;
    readonly hits: readonly TextHit[];
  } | null,
  meaning: readonly MeaningHit[] | null,
  page: {
    readonly offset: number;
    readonly limit: number;
    readonly snippetWords: number;
  }
): { readonly hits: Hit[]; readonly more: boolean } => {
  const words = found?.hits ?? null;
  const lists = [words, meaning].filter((list) => list !== null);
  const keys = fuse(lists.map((list) => list.map((hit) => hit.key)));
  const wordHits = new Map(words?.map((hit) => [hit.key, hit]));
  const meaningHits = new Map(meaning?.map((hit) => [hit.key, hit]));
  const end = page.offset + page.limit;
  const shown = keys.slice(page.offset, end);
  const hits = store.conversations(shown).map((conversation) => {
    const word = wordHits.get(conversation.key);
    const close = meaningHits.get(conversation.key);
    // The snippet is made for the shown hits only.
    const said =
      word?.message === null || word === undefined || found === null
        ? null
        : store.snippetOf(found.expression, word.message, page.snippetWords);
    return {
      ...info(conversation),
      matchedBy: matchedBy(word, close, said !== null),
      messageId: said?.messageId ?? close?.messageId ?? null,
      snippet:
        said?.snippet ?? close?.passage.slice(0, PASSAGE_SNIPPET) ?? null,
    };
  });
  return { hits, more: keys.length > end };
};

const retrievalOf = (
  words: readonly unknown[] | null,
  meaning: readonly unknown[] | null
): Retrieval => {
  if (words !== null && meaning !== null) {
    return "words and meaning";
  }
  return meaning === null ? "words" : "meaning";
};

export const searchLive = implement(search, (input) =>
  Effect.gen(function* searchHandler() {
    const log = yield* EvlogLogger;
    const value = yield* settings.get;
    const { store } = yield* Index;
    const filter = yield* filterOf(input);
    const notes: string[] = [];
    const page = {
      limit: input.limit ?? value.searchLimit,
      offset: input.offset ?? 0,
    };
    const ask: Ask = {
      filter,
      // Every page ranks to the same depth, so the fused order is the same on every page: a hit
      // never shows twice or goes missing between them.
      limit: SEARCH_DEPTH,
      mode: input.mode ?? "both",
      note: (text) => {
        notes.push(text);
      },
      query: input.query,
      snippetWords: value.snippetWords,
      store,
      value,
    };
    log.set({
      search: {
        dated: filter.after !== null || filter.before !== null,
        limit: page.limit,
        mode: ask.mode,
        offset: page.offset,
        source: input.source ?? "all",
      },
    });
    const words = yield* byWords(ask);
    const ranked = yield* byMeaning(ask);
    const meaning = ranked?.hits ?? null;
    const unprepared = ranked?.unprepared ?? 0;
    if (unprepared > 0) {
      ask.note(
        "Search by meaning missed passages still being prepared. Check chat-history::status and search again later."
      );
    }
    // Asked for both with a query of no words and meaning unavailable: nothing was searched.
    if (words === null && meaning === null) {
      return yield* new NoWords({ mode: "words" });
    }
    const { hits, more } = hitsOf(store, words, meaning, {
      ...page,
      snippetWords: value.snippetWords,
    });
    const retrieval = retrievalOf(words?.hits ?? null, meaning);
    const newest = store.lastImportAt(filter.sources);
    log.set({ search: { hits: hits.length, retrieval } });
    const answer: Types.Mutable<typeof search.output.Type> = {
      asOf: newest === null ? null : iso(newest),
      hits,
      nextOffset:
        more && page.offset + page.limit <= MAX_OFFSET
          ? page.offset + page.limit
          : null,
      note: notes.length === 0 ? null : notes.join(" "),
      retrieval,
    };
    if (unprepared > 0) {
      answer.unpreparedPassages = unprepared;
    }
    return answer;
  })
);
