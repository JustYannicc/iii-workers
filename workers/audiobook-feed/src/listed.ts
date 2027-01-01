// Reading what is in the feeds: the list, short and some books at a time, since an agent is given no
// answer of a whole library with every chapter, and one book whole.

import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { LIBRARY } from "./access.ts";
import { getBook, listBooks, NotInFeed } from "./contracts.ts";
import type { Book, Entry } from "./contracts.ts";
import { withFeed } from "./copy.ts";
import { reachOf } from "./reach.ts";
import { libraryFeedUrl } from "./routes.ts";
import { settings } from "./settings.ts";
import { asins, entriesOf, entry, withToken } from "./store.ts";

/** Books in an answer unless asked otherwise. */
const PAGE = 50;

/** Whether a feed has a token, and which one by its id; never the token or its hash. */
const tokenOf = (
  open: ReadonlyMap<string, string | undefined>,
  feed: string
) => {
  const has_token = open.has(feed);
  const token_id = open.get(feed);
  return token_id === undefined ? { has_token } : { has_token, token_id };
};

/** A book's length: its files' together, else where its last chapter ends; undefined if unknown. */
const lengthOf = ({ chapters, files }: Book): number | undefined => {
  let total = 0;
  for (const { duration_ms } of files) {
    if (duration_ms === undefined) {
      const last = chapters.at(-1);
      return last === undefined ? undefined : last.start_ms + last.length_ms;
    }
    total += duration_ms;
  }
  return total;
};

/** A record without its files and chapters, but how many and how long. */
const shortOf = ({ book, kept: _kept, ...record }: Entry) => {
  if (book === undefined) {
    return record;
  }
  const short = {
    ...record,
    added_at: book.added_at,
    authors: book.authors,
    // A book in parts has a file for each, and no chapters inside.
    chapters: book.chapters.length || book.files.length,
  };
  const length_ms = lengthOf(book);
  return length_ms === undefined ? short : { ...short, length_ms };
};

export const listBooksLive = implement(listBooks, ({ cursor, limit }) =>
  Effect.gen(function* listing() {
    const { privateAddress } = yield* settings.get;
    const all = yield* asins;
    const left =
      cursor === undefined ? all : all.filter((asin) => asin > cursor);
    const wanted = left.slice(0, limit ?? PAGE);
    const open = yield* withToken([LIBRARY, ...wanted]);
    const books = (yield* entriesOf(wanted)).map((each) => ({
      ...shortOf(withFeed(each, privateAddress)),
      ...tokenOf(open, each.asin),
    }));
    const log = yield* EvlogLogger;
    log.set({ feed: { books: books.length, total: all.length } });
    return {
      books,
      library_feed: libraryFeedUrl(privateAddress),
      library_token: tokenOf(open, LIBRARY),
      next_cursor: left.length > wanted.length ? (wanted.at(-1) ?? null) : null,
      reach: reachOf(privateAddress),
      total: all.length,
    };
  })
);

export const getBookLive = implement(getBook, ({ asin }) =>
  Effect.gen(function* reading() {
    const known = yield* entry(asin);
    if (known === undefined) {
      return yield* new NotInFeed({ asin });
    }
    // No address in it: only the list says where a feed is.
    const { feed: _feed, ...whole } = known;
    return whole;
  })
);
