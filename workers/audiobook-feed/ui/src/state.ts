// The page's state, data and calls, as Effect atoms: no React here, so tests read them directly.
// Each call goes through the worker's own contract (src/contracts.ts). An address opens books, so
// it is only ever in `given`, in this tab's memory, until the person puts it away or it opens
// nothing any more: never in the page's address, the browser's storage or a log.
import type { LiveAnnouncement } from "@iii-dev/console-ui";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import { AtomRegistry } from "effect/reactivity/AtomRegistry";
import {
  consoleRuntime,
  live,
  requireConnected,
  tabReturn,
} from "iii-effect-ui";
import { call, configChangeId } from "iii-effect/client";
import { CallFailed } from "iii-effect/contract";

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

/** A feed's name, as the worker has it. */
export const keyOf = ({ asin }: Feed) => asin ?? "library";

const inputOf = ({ asin }: Feed) => (asin === undefined ? {} : { asin });

/** An address made here, shown this once, and how its copy went. */
export interface Given {
  readonly address: string;
  /**
   * `earlier`: copied, and another one after it. `moved`: copied, and the private address was changed
   * since. `refused`: the browser did not take it.
   */
  readonly copy: "copied" | "earlier" | "making" | "moved" | "refused";
  readonly token_id: string;
}

/** The addresses made here and not put away yet, by feed. */
export const given = Atom.make<ReadonlyMap<string, Given>>(new Map());

/** `all` without these feeds' addresses. */
export const without = (
  all: ReadonlyMap<string, Given>,
  feeds: readonly string[]
): ReadonlyMap<string, Given> =>
  new Map([...all].filter(([feed]) => !feeds.includes(feed)));

/** `all` once the browser took this feed's address, or not: then the one before is still there. */
export const afterCopy = (
  all: ReadonlyMap<string, Given>,
  feed: string,
  isCopied: boolean
): ReadonlyMap<string, Given> =>
  new Map(
    [...all].map(([key, shown]) => {
      if (key === feed) {
        return [key, { ...shown, copy: isCopied ? "copied" : "refused" }];
      }
      return [
        key,
        isCopied && shown.copy === "copied"
          ? { ...shown, copy: "earlier" }
          : shown,
      ];
    })
  );

/** What the person is asked before it happens. */
export interface Question {
  readonly about: "close" | "first" | "replace";
  readonly feed: Feed;
}
export const question = Atom.make<Question | undefined>(undefined);

/** What went wrong last, and for which feed. */
export interface Problem {
  readonly about: Question["about"];
  readonly feed: Feed;
  readonly text: string;
}
export const problem = Atom.make<Problem | undefined>(undefined);

/** What was done last, for a screen reader: read out by the page's one live region. */
export const said = Atom.make<LiveAnnouncement | undefined>(undefined);

/** The next thing said: read out also when it is the same words again. */
export const sayingNext =
  (text: string) =>
  (last: LiveAnnouncement | undefined): LiveAnnouncement => ({
    seq: (last?.seq ?? 0) + 1,
    text,
    urgency: "polite",
  });

type Library = typeof listBooks.output.Type;

/** What the list says of a feed: where it is now, if it can be opened, and its token. */
const listedOf = (
  { books: all, library_feed, library_token }: Library,
  feed: string
) =>
  feed === "library"
    ? { ...library_token, feed: library_feed }
    : all.find(({ asin }) => asin === feed);

/** An address shown here, at the place its feed has now: the private address may have changed. */
const atItsPlace = (shown: Given, place: string | undefined): Given => {
  const key = shown.address.slice(shown.address.indexOf("?key="));
  return place === undefined || shown.address === `${place}${key}`
    ? shown
    : { ...shown, address: `${place}${key}`, copy: "moved" };
};

/**
 * Every book: the list answers some at a time, and the page searches and orders them all. When the
 * private address changes between two answers it starts over: an address shown here would otherwise
 * move to the new place while the page still goes by where the old one opened.
 */
const readAll = Effect.gen(function* readingAll() {
  let last = yield* call(listBooks, { limit: 100 });
  let all = [...last.books];
  while (last.next_cursor !== null) {
    const next = yield* call(listBooks, {
      cursor: last.next_cursor,
      limit: 100,
    });
    if (next.library_feed === last.library_feed) {
      all.push(...next.books);
      last = next;
    } else {
      last = yield* call(listBooks, { limit: 100 });
      all = [...last.books];
    }
  }
  return { ...last, books: all };
});

/**
 * Reads the books, and holds each address shown here to what they say: one its feed no longer has
 * goes, closed or replaced in another tab or a terminal, and one whose place changed is shown at the
 * new one. Only one that was here before the read is judged by it.
 */
const readBooks = Effect.gen(function* readingBooks() {
  const registry = yield* AtomRegistry;
  const before = registry.get(given);
  const library = yield* readAll;
  const now = registry.get(given);
  const held = [...now].flatMap(([feed, shown]): [string, Given][] => {
    const listed = listedOf(library, feed);
    if (before.get(feed)?.token_id !== shown.token_id) {
      return [[feed, shown]];
    }
    return listed?.token_id === shown.token_id
      ? [[feed, atItsPlace(shown, listed.feed)]]
      : [];
  });
  if (
    held.length < now.size ||
    held.some(([feed, at]) => now.get(feed) !== at)
  ) {
    registry.set(given, new Map(held));
  }
  // A close without an answer worked after all once the feed has no address: its message and its
  // question are over, and it is said as any other close is.
  const last = registry.get(problem);
  if (
    last?.about === "close" &&
    listedOf(library, keyOf(last.feed))?.has_token !== true
  ) {
    registry.set(problem, undefined);
    const asked = registry.get(question);
    if (asked?.about === "close" && keyOf(asked.feed) === keyOf(last.feed)) {
      registry.set(question, undefined);
    }
    registry.update(said, sayingNext(`Address of ${last.feed.title} closed.`));
  }
  return library;
});

/**
 * Every book, read again when one is added, copied, brought over or taken out, when an address is
 * closed, and when the settings change, wherever that happens. Making an address tells nobody (its
 * answer holds the address), so this page reads again after its own, and after another's when the
 * person comes back to it.
 */
export const books = live(
  () => readBooks,
  [
    addBook,
    importBook,
    onNewBook,
    removeBook,
    revokeToken,
    sync,
    configChangeId("audiobook-feed"),
    tabReturn,
  ]
);

export const search = Atom.make("");
export const order = Atom.make<Order>("newest");

const readAgain = Effect.gen(function* readingAgain() {
  (yield* AtomRegistry).refresh(books);
});

const drop = (feed: Feed) =>
  Effect.gen(function* dropping() {
    const registry = yield* AtomRegistry;
    registry.set(given, without(registry.get(given), [keyOf(feed)]));
  });

/**
 * Makes a feed's address and shows it. Making one ends the address before it, so the worker refuses
 * (FeedHasToken) while there is one, unless `replace` says the person was asked. Not sent while the
 * console is disconnected: it would go out once it is back, long after the click.
 */
export const makeAddress = consoleRuntime.fn<{
  readonly feed: Feed;
  readonly replace: boolean;
}>()(({ feed, replace }) =>
  Effect.gen(function* making() {
    yield* requireConnected;
    const { token_id, with_token: address } = yield* call(mintToken, {
      ...inputOf(feed),
      replace,
    }).pipe(
      // No answer to a replacing: it may be done all the same, and the address shown here ended.
      Effect.tapError((error) =>
        replace && error instanceof CallFailed ? drop(feed) : Effect.void
      ),
      Effect.tapError(() => readAgain)
    );
    const registry = yield* AtomRegistry;
    registry.set(
      given,
      new Map(registry.get(given)).set(keyOf(feed), {
        address,
        copy: "making",
        token_id,
      })
    );
    yield* readAgain;
    return address;
  })
);

/** Closes a feed's address: it opens for nobody until another is made. */
export const closeAddress = consoleRuntime.fn<Feed>()((feed) =>
  requireConnected.pipe(
    Effect.andThen(() => call(revokeToken, inputOf(feed))),
    Effect.andThen(() => drop(feed)),
    Effect.ensuring(readAgain)
  )
);

/** An address is being made, copied or closed: the buttons wait until all of it is done. */
export const working = Atom.make(false);
