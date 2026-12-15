// The functions: what is in the feeds, adding and taking out a book, bringing in files already in
// storage, the sync, and the observer that copies a book the moment Audible says it is new.

import { randomUUID } from "node:crypto";

import { listLibrary } from "audible/contracts";
import { Effect } from "effect";
import {
  call,
  CurrentInvocation,
  EvlogLogger,
  implement,
  saidOnce,
} from "iii-effect";

import { hashOf, LIBRARY, mintToken as newToken } from "./access.ts";
import {
  addBook,
  importBook,
  listBooks,
  MissingFile,
  mintToken,
  revokeToken,
  NotInFeed,
  onNewBook,
  removeBook,
  sync,
} from "./contracts.ts";
import type { BookMarketplace, Entry } from "./contracts.ts";
import { copy, now, withFeed } from "./copy.ts";
import { bookFeedUrl, libraryFeedUrl } from "./routes.ts";
import { settings } from "./settings.ts";
import { deleteObject, headObject } from "./storage.ts";
import { entries, entry, forgetToken, keepToken, save } from "./store.ts";

export const listBooksLive = implement(listBooks, () =>
  Effect.gen(function* listing() {
    const { privateAddress } = yield* settings.get;
    const books = (yield* entries)
      .map((each) => withFeed(each, privateAddress))
      .toSorted((a, b) => a.title.localeCompare(b.title));
    const log = yield* EvlogLogger;
    log.set({ feed: { books: books.length } });
    return { books, library_feed: libraryFeedUrl(privateAddress) };
  })
);

export const addBookLive = implement(
  addBook,
  ({ account, asin, marketplace, wait_seconds }) =>
    Effect.gen(function* adding() {
      const { waitSeconds } = yield* settings.get;
      const known = yield* entry(asin);
      // Added by hand: a book taken out before is wanted again.
      if (known?.status === "skipped") {
        yield* save({ ...known, status: "failed", reason: "added again" });
      }
      return yield* copy(
        asin,
        wait_seconds ?? waitSeconds,
        account,
        marketplace
      );
    })
);

export const removeBookLive = implement(removeBook, ({ asin, delete_files }) =>
  Effect.gen(function* removing() {
    const known = yield* entry(asin);
    if (!known) {
      return yield* new NotInFeed({ asin });
    }
    if (delete_files === true && known.book) {
      const files = [
        ...known.book.files,
        ...(known.book.cover ? [known.book.cover] : []),
      ];
      yield* Effect.forEach(
        files,
        ({ bucket, key }) => call(deleteObject, { bucket, key }),
        {
          discard: true,
        }
      );
    }
    const { book: _dropped, feed: _feed, ...rest } = known;
    return yield* save({ ...rest, status: "skipped", tried_at: now() });
  })
);

export const importBookLive = implement(importBook, (input) =>
  Effect.gen(function* importing() {
    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach takes the items first and the function second; there is no thisArg.
    const files = yield* Effect.forEach(input.files, (file) =>
      call(headObject, { bucket: file.bucket, key: file.key }).pipe(
        Effect.mapError(
          () => new MissingFile({ bucket: file.bucket, key: file.key })
        ),
        Effect.map((head) => ({
          bucket: file.bucket,
          bytes: head.size,
          content_type: head.content_type,
          key: file.key,
          ...(file.duration_ms === undefined
            ? {}
            : { duration_ms: file.duration_ms }),
          ...(file.title === undefined ? {} : { title: file.title }),
        }))
      )
    );
    const { privateAddress } = yield* settings.get;
    const known = yield* entry(input.asin);
    const saved = yield* save({
      asin: input.asin,
      book: {
        added_at: known?.book?.added_at ?? now(),
        asin: input.asin,
        authors: input.authors ?? [],
        chapters: input.chapters ?? [],
        files,
        narrators: input.narrators ?? [],
        title: input.title,
        ...(input.cover ? { cover: input.cover } : {}),
        ...(input.summary !== undefined && input.summary !== ""
          ? { summary: input.summary }
          : {}),
      },
      status: "ready",
      title: input.title,
      tried_at: now(),
    });
    return withFeed(saved, privateAddress);
  })
);

/** Every book in the account's library, page by page. */
const library = (account: string | undefined) =>
  Effect.gen(function* readLibrary() {
    const found: {
      asin: string;
      kind: string;
      marketplace: BookMarketplace;
      title: string;
    }[] = [];
    for (let page = 1; page <= 100; page += 1) {
      const { items } = yield* call(listLibrary, {
        limit: 50,
        page,
        ...(account === undefined ? {} : { account }),
      });
      found.push(
        ...items.map(({ asin, kind, marketplace, title }) => ({
          asin,
          kind,
          marketplace,
          title,
        }))
      );
      if (items.length < 50) {
        break;
      }
    }
    return found;
  });

const FAILED_AGAIN_MS = 60 * 60_000;

/** Which books to copy now: those under way first, then failed ones, then (for `all`) the rest. */
const due = (
  known: readonly Entry[],
  owned:
    | readonly { asin: string; marketplace: BookMarketplace; title: string }[]
    | undefined
) => {
  const byAsin = new Map(known.map((each) => [each.asin, each]));
  const copying = known.filter((each) => each.status === "copying");
  const failed = known.filter(
    (each) =>
      each.status === "failed" &&
      Date.now() - Date.parse(each.tried_at ?? "") > FAILED_AGAIN_MS
  );
  const missing = (owned ?? []).filter((book) => !byAsin.has(book.asin));
  return { copying, failed, missing };
};

export const syncLive = implement(sync, () =>
  Effect.gen(function* syncing() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const account = current.account === "" ? undefined : current.account;
    const known = yield* entries;
    const owned =
      current.copy === "all"
        ? (yield* library(account)).filter((book) => book.kind !== "plus")
        : undefined;
    const { copying, failed, missing } = due(known, owned);
    // At most parallelCopies copies at a time: one already copying takes a place.
    const room = Math.max(0, current.parallelCopies - copying.length);
    const fresh = [...failed, ...missing].slice(0, room);
    for (const book of missing.filter((each) => fresh.includes(each))) {
      yield* save({
        asin: book.asin,
        marketplace: book.marketplace,
        status: "copying",
        title: book.title,
        tried_at: now(),
      });
    }
    // Saved with its marketplace above, or earlier: copy() reads it from the book's record.
    const started = [...copying, ...fresh].map((each) => each.asin);
    // Each call starts its copy, or looks at it, and answers at once. A failure is on the book's
    // record (copy() keeps it there), and said once per change on this sync's wide event.
    yield* Effect.forEach(
      started,
      (asin) =>
        copy(asin, 0, account).pipe(saidOnce(`copy of ${asin}`), Effect.asVoid),
      { concurrency: 4, discard: true }
    );
    const result = {
      already: known.filter((each) => each.status === "ready").length,
      skipped: known.filter((each) => each.status === "skipped").length,
      started,
    };
    log.set({
      sync: {
        ...result,
        started: started.length,
        waiting: missing.length - fresh.length,
      },
    });
    return result;
  })
);

/**
 * The id this worker observes audible::on-purchase under, made at start: the engine gives an
 * observer's id to no other connection, and lets nobody but the worker serving the event send an
 * activation of it.
 */
export const NEW_BOOKS_OBSERVER = `audiobook-feed-new-books-${randomUUID()}`;

export const onNewBookLive = implement(onNewBook, ({ input }) =>
  Effect.gen(function* newBook() {
    const log = yield* EvlogLogger;
    // Only an activation of this worker's own observer copies: a direct call (an agent's
    // included) does nothing, so the agents' denial of this function is a second lock.
    const invocation = yield* CurrentInvocation;
    if (invocation?.observer !== NEW_BOOKS_OBSERVER) {
      log.set({
        new_book: { ignored: "not an activation of the feed's own observer" },
      });
      return { started: false };
    }
    const current = yield* settings.get;
    const wanted =
      current.copy !== "none" &&
      input.kind !== "plus" &&
      (current.account === "" || current.account === input.account);
    log.set({ new_book: { asin: input.asin, wanted } });
    // A book taken out stays out, and one in the feeds or being copied is left as it is.
    const known = (yield* entry(input.asin))?.status;
    if (
      !wanted ||
      known === "skipped" ||
      known === "ready" ||
      known === "copying"
    ) {
      return { started: false };
    }
    yield* save({
      asin: input.asin,
      marketplace: input.marketplace,
      status: "copying",
      title: input.title,
      tried_at: now(),
    });
    // A failure is on the book's record (copy() keeps it there) and said on this event's wide
    // event; a sync an hour later tries the book again.
    yield* copy(input.asin, 0, input.account, input.marketplace).pipe(
      saidOnce(`copy of ${input.asin}`),
      Effect.asVoid
    );
    return { started: true };
  })
);

// The token is returned this once and kept only as its hash. The worker keeps its payloads out of
// traces, and agent-guard's default deny list keeps it from agents.
export const mintTokenLive = implement(mintToken, ({ asin }) =>
  Effect.gen(function* minting() {
    const { privateAddress } = yield* settings.get;
    const feed = asin ?? LIBRARY;
    const token = newToken();
    yield* keepToken(feed, hashOf(token));
    const address =
      asin === undefined
        ? libraryFeedUrl(privateAddress)
        : bookFeedUrl(privateAddress, asin);
    const log = yield* EvlogLogger;
    log.set({ token: { feed, minted: true } });
    return {
      address,
      feed,
      token,
      with_token: `${address}?key=${token}`,
    };
  })
);

export const revokeTokenLive = implement(revokeToken, ({ asin }) =>
  Effect.gen(function* revoking() {
    const feed = asin ?? LIBRARY;
    const revoked = yield* forgetToken(feed);
    const log = yield* EvlogLogger;
    log.set({ token: { feed, revoked } });
    return { feed, revoked };
  })
);
