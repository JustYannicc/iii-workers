// The page's state, data and calls, as Effect atoms: no React here, so tests read them directly.
// Each call goes through the worker's own contract (src/contracts.ts). An address opens books, so
// it is only ever in `given`, in this tab's memory, until the person puts it away: never in the
// page's address, the browser's storage or a log.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import { AtomRegistry } from "effect/reactivity/AtomRegistry";
import {
  consoleRuntime,
  query,
  requireConnected,
  tabReturn,
} from "iii-effect-ui";
import { call, configChangeId } from "iii-effect/client";

import {
  addBook,
  importBook,
  listBooks,
  mintToken,
  onNewBook,
  removeBook,
  revokeToken,
  sync,
} from "../../src/contracts.ts";
import type { Order } from "./books.ts";

/** One book's feed, or the feed of every book when it names none. */
export interface Feed {
  readonly asin?: string;
  readonly title: string;
}
export const EVERY_BOOK: Feed = { title: "all your books" };

export const isSameFeed = (one: Feed | undefined, other: Feed) =>
  one !== undefined && one.asin === other.asin;

const inputOf = ({ asin }: Feed) => (asin === undefined ? {} : { asin });

/**
 * Every book, read again when one is added, copied, brought over or taken out, when an address is
 * closed, and when the settings change, wherever that happens. Making an address tells nobody (its
 * answer holds the address), so this page reads again after its own, and any other when the person
 * comes back to it.
 */
export const books = query(listBooks, {}, [
  addBook,
  importBook,
  onNewBook,
  removeBook,
  revokeToken,
  sync,
  configChangeId("audiobook-feed"),
  tabReturn,
]);

export const search = Atom.make("");
export const order = Atom.make<Order>("newest");

/** The feed has an address already, made after this page last looked: nothing was changed. */
export class AlreadyHasAddress extends Data.TaggedError("AlreadyHasAddress") {}

const hasAddress = (
  { books: all, library_has_token }: typeof listBooks.output.Type,
  { asin }: Feed
) =>
  asin === undefined
    ? library_has_token
    : all.some((book) => book.asin === asin && book.has_token);

const readAgain = Effect.gen(function* readingAgain() {
  (yield* AtomRegistry).refresh(books);
});

/**
 * Makes a feed's address. Making one ends the address before it, so without `replace` the worker is
 * asked first whether there is one by now, and nothing is made if so. Not sent while the console is
 * disconnected: it would go out once it is back, and end an address long after the click.
 */
export const makeAddress = consoleRuntime.fn<{
  readonly feed: Feed;
  readonly replace: boolean;
}>()(({ feed, replace }) =>
  Effect.gen(function* making() {
    yield* requireConnected;
    if (!replace) {
      const now = yield* call(listBooks, {});
      if (hasAddress(now, feed)) {
        yield* readAgain;
        return yield* new AlreadyHasAddress();
      }
      yield* requireConnected;
    }
    const made = yield* call(mintToken, inputOf(feed)).pipe(
      // After a failure too: the answer may be lost and the address made.
      Effect.ensuring(readAgain)
    );
    return made.with_token;
  })
);

/** Closes a feed's address: it opens for nobody until another is made. */
export const closeAddress = consoleRuntime.fn<Feed>()((feed) =>
  requireConnected.pipe(
    Effect.andThen(() => call(revokeToken, inputOf(feed))),
    Effect.ensuring(readAgain)
  )
);

/** What the person is asked before it happens. */
export interface Question {
  readonly about: "close" | "first" | "replace";
  readonly feed: Feed;
}
export const question = Atom.make<Question | undefined>(undefined);

/** The address just made, shown this once, and whether it is on the clipboard. */
export interface Given {
  readonly address: string;
  readonly copied: boolean;
  readonly feed: Feed;
}
export const given = Atom.make<Given | undefined>(undefined);

/** What went wrong last, and for which feed. */
export interface Problem {
  readonly feed: Feed;
  readonly text: string;
}
export const problem = Atom.make<Problem | undefined>(undefined);
