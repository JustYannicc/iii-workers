// The functions: what is in the feeds, adding and taking out a book, bringing in files already in
// storage, and the observer that copies a book the moment Audible says it is new. The sync is in
// src/sync.ts.

import { randomUUID } from "node:crypto";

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
  FeedHasToken,
  importBook,
  listBooks,
  MissingFile,
  mintToken,
  revokeToken,
  NotInFeed,
  onNewBook,
  removeBook,
} from "./contracts.ts";
import { copy, copyAsked, now, withFeed } from "./copy.ts";
import { reachOf } from "./reach.ts";
import { bookFeedUrl, libraryFeedUrl } from "./routes.ts";
import { settings } from "./settings.ts";
import { deleteObject, headObject } from "./storage.ts";
import {
  entries,
  entry,
  feedsWithToken,
  forgetToken,
  keepToken,
  save,
} from "./store.ts";
import { accountOf, isFor, startedFor } from "./whose.ts";

/** Whether a feed has a token, and which one by its id; never the token or its hash. */
const tokenOf = (
  open: ReadonlyMap<string, string | undefined>,
  feed: string
) => {
  const has_token = open.has(feed);
  const token_id = open.get(feed);
  return token_id === undefined ? { has_token } : { has_token, token_id };
};

export const listBooksLive = implement(listBooks, () =>
  Effect.gen(function* listing() {
    const { privateAddress } = yield* settings.get;
    const open = yield* feedsWithToken;
    const books = (yield* entries)
      .map((each) => ({
        ...withFeed(each, privateAddress),
        ...tokenOf(open, each.asin),
      }))
      .toSorted((a, b) => a.title.localeCompare(b.title));
    const log = yield* EvlogLogger;
    log.set({ feed: { books: books.length } });
    return {
      books,
      library_feed: libraryFeedUrl(privateAddress),
      library_token: tokenOf(open, LIBRARY),
      reach: reachOf(privateAddress),
    };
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
      return yield* copyAsked(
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
        added_at: input.added_at ?? known?.book?.added_at ?? now(),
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
    const known = yield* entry(input.asin);
    if (!wanted || known?.status === "skipped") {
      return { started: false };
    }
    // The buyer by connect's id: a name can be another account's since.
    const buyer = yield* accountOf(input.account);
    const whose =
      buyer === undefined
        ? undefined
        : { ...buyer, marketplace: input.marketplace };
    // A book taken out stays out; its copy for this account and marketplace, ready or under way,
    // is left as it is, and so is another account's copy still under way or being tried.
    if (
      whose === undefined ||
      (known !== undefined &&
        (isFor(known, whose)
          ? known.status !== "failed"
          : known.status !== "ready" && startedFor(known) !== undefined))
    ) {
      log.set({ new_book: { buyer_known: whose !== undefined } });
      return { started: false };
    }
    yield* save({
      account: whose.account,
      account_id: whose.accountId,
      asin: input.asin,
      marketplace: input.marketplace,
      status: "copying",
      title: input.title,
      tried_at: now(),
    });
    // A failure is on the book's record (copy() keeps it there) and said on this event's wide
    // event; a sync an hour later tries the book again.
    yield* copy(input.asin, 0, whose).pipe(
      saidOnce(`copy of ${input.asin}`),
      Effect.asVoid
    );
    return { started: true };
  })
);

// The token is returned this once and kept only as its hash. The worker keeps its payloads out of
// traces, and agent-guard's default deny list keeps it from agents.
export const mintTokenLive = implement(mintToken, ({ asin, replace }) =>
  Effect.gen(function* minting() {
    const { privateAddress } = yield* settings.get;
    const feed = asin ?? LIBRARY;
    const log = yield* EvlogLogger;
    const token = newToken();
    const token_id = randomUUID();
    const isKept = yield* keepToken(feed, {
      hash: hashOf(token),
      id: token_id,
      replace: replace ?? false,
    });
    log.set({ token: { feed, minted: isKept } });
    if (!isKept) {
      return yield* new FeedHasToken({ feed });
    }
    const address =
      asin === undefined
        ? libraryFeedUrl(privateAddress)
        : bookFeedUrl(privateAddress, asin);
    return {
      address,
      feed,
      token,
      token_id,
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
