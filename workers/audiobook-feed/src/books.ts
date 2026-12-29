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
import { headObject } from "iii-effect-adapters/storage";
import {
  isNotInStorage,
  storageError,
} from "iii-effect-adapters/storage-error";

import { hashOf, LIBRARY, mintToken as newToken } from "./access.ts";
import {
  addBook,
  AlreadyInFeed,
  CopyFailed,
  FeedHasToken,
  importBook,
  listBooks,
  MissingFile,
  mintToken,
  revokeToken,
  NotInFeed,
  onNewBook,
  OtherBucket,
  removeBook,
  StorageSilent,
  WrongFile,
} from "./contracts.ts";
import type { Entry, Kept, StoredFile } from "./contracts.ts";
import { copy, copyAsked, now, withFeed } from "./copy.ts";
import type { Asked } from "./copy.ts";
import { hadOf, haveSame, keeping } from "./kept.ts";
import { reachOf } from "./reach.ts";
import { bookFeedUrl, libraryFeedUrl } from "./routes.ts";
import { settings } from "./settings.ts";
import { isInStorage } from "./storage.ts";
import {
  change,
  entries,
  entry,
  feedsWithToken,
  forgetToken,
  keepToken,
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

const FILES_AWAY =
  "it was imported, and storage does not have its files now; name an account to copy it from Audible instead";
const STORAGE_AWAY =
  "storage did not say whether its files are there, so nothing was changed; try again";

/** Whether a book is in the feeds, or a copy of it is under way. */
const isIn = (record: Entry | undefined) =>
  record?.status === "ready" || record?.status === "copying";

/** Whether storage has every file of a book: only then can the feeds serve it. */
const filesOf = ({ cover, files }: Kept["book"]) =>
  Effect.forEach(
    [...files, ...(cover === undefined ? [] : [cover])],
    ({ bucket, key }) => isInStorage(bucket, key),
    { concurrency: 4 }
  ).pipe(
    Effect.map((found) => {
      if (found.includes("missing")) {
        return "missing" as const;
      }
      return found.includes("unknown")
        ? ("unknown" as const)
        : ("there" as const);
    })
  );

/**
 * A book the feeds had, put in again as it was, `added_at` included. Undefined when a copy has to
 * be made: its files are gone, or the call names another account or marketplace than it was copied
 * for. An imported book is nobody's copy, so only a named account asks for another.
 */
const putBack = (known: Entry, had: Kept, asked: Asked) =>
  Effect.gen(function* puttingBack() {
    const { asin } = known;
    const isImported = had.account_id === undefined;
    const isOthers =
      asked.account !== undefined ||
      (asked.marketplace !== undefined && !isImported);
    if (isOthers) {
      const whose = yield* accountOf(asked.account ?? had.account);
      const isSame =
        whose?.accountId === had.account_id &&
        (asked.marketplace ?? had.marketplace) === had.marketplace;
      if (isImported || !isSame) {
        return;
      }
    }
    const files = yield* filesOf(had.book);
    if (files === "unknown") {
      return yield* new CopyFailed({ asin, reason: STORAGE_AWAY });
    }
    if (files === "missing") {
      // Only its record knows an imported book: it stays there, for when its files are back.
      return isImported
        ? yield* new CopyFailed({ asin, reason: FILES_AWAY })
        : undefined;
    }
    // Only over the record this read: whatever the book is since, that is the later word.
    const { after } = yield* change(asin, (since) =>
      isIn(since) || !haveSame(since, known)
        ? (since ?? known)
        : {
            ...had,
            asin,
            status: "ready",
            title: had.book.title,
            tried_at: now(),
          }
    );
    return after;
  });

export const addBookLive = implement(
  addBook,
  ({ account, asin, marketplace, wait_seconds }) =>
    Effect.gen(function* adding() {
      const { privateAddress, waitSeconds } = yield* settings.get;
      const known = yield* entry(asin);
      const had = hadOf(known);
      const asked = { account, marketplace };
      if (known !== undefined && !isIn(known) && had !== undefined) {
        const back = yield* putBack(known, had, asked);
        if (back !== undefined) {
          return withFeed(back, privateAddress);
        }
      }
      return yield* copyAsked(asin, wait_seconds ?? waitSeconds, asked, known);
    })
);

export const removeBookLive = implement(removeBook, ({ asin }) =>
  Effect.gen(function* removing() {
    const known = yield* entry(asin);
    if (!known) {
      return yield* new NotInFeed({ asin });
    }
    // The book stays on the record, as its own account's: the feeds serve only what is ready.
    const { after } = yield* change(asin, (since = known) => {
      const { feed: _feed, kept: _kept, ...rest } = since;
      const had = hadOf(since);
      return had === undefined
        ? { ...rest, status: "skipped", tried_at: now() }
        : {
            ...had,
            asin,
            status: "skipped",
            title: had.book.title,
            tried_at: now(),
          };
    });
    return after;
  })
);

/** What a podcast app plays, by the type storage has for it or, where that says nothing, its name. */
const isAudio = (type: string, key: string) =>
  /^(?:audio\/|video\/mp4|application\/ogg)/iu.test(type) ||
  (/^(?:application|binary)\/octet-stream/iu.test(type) &&
    /\.(?:aac|flac|m4a|m4b|mp3|mp4|ogg|opus|wav)$/iu.test(key));

/** A stored file's size and type, once it is what `wanted` says. */
const stored = ({ bucket, key }: StoredFile, wanted: WrongFile["wanted"]) =>
  call(headObject, { bucket, key }).pipe(
    Effect.mapError((failed) =>
      isNotInStorage(failed)
        ? new MissingFile({ bucket, key })
        : new StorageSilent({ bucket, code: storageError(failed).code, key })
    ),
    Effect.filterOrFail(
      ({ content_type }) =>
        wanted === "audio"
          ? isAudio(content_type, key)
          : /^image\//iu.test(content_type),
      ({ content_type }) => new WrongFile({ bucket, content_type, key, wanted })
    )
  );

export const importBookLive = implement(importBook, (input) =>
  Effect.gen(function* importing() {
    if (isIn(yield* entry(input.asin))) {
      return yield* new AlreadyInFeed({ asin: input.asin });
    }
    const { importBuckets, privateAddress } = yield* settings.get;
    // Before storage is asked anything: what another bucket holds is not said.
    const other = [
      ...input.files,
      ...(input.cover === undefined ? [] : [input.cover]),
    ].find(({ bucket }) => !importBuckets.includes(bucket));
    if (other !== undefined) {
      return yield* new OtherBucket({
        bucket: other.bucket,
        setting: "importBuckets",
      });
    }
    if (input.cover !== undefined) {
      yield* stored(input.cover, "image");
    }
    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach takes the items first and the function second; there is no thisArg.
    const files = yield* Effect.forEach(input.files, (file) =>
      stored(file, "audio").pipe(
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
    // From the record as it is now: storage took a while, and a copy may have begun meanwhile.
    const { after, before } = yield* change(input.asin, (since) =>
      since !== undefined && isIn(since)
        ? since
        : {
            asin: input.asin,
            book: {
              // One that was taken out keeps its place among the others.
              added_at: input.added_at ?? hadOf(since)?.book.added_at ?? now(),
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
          }
    );
    if (isIn(before)) {
      return yield* new AlreadyInFeed({ asin: input.asin });
    }
    const placed = withFeed(after, privateAddress);
    const replaced = hadOf(before)?.book;
    return replaced === undefined ? placed : { ...placed, before: replaced };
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
    // The event has the account's stored name; the setting may have the name shown on Connections.
    const isChosen =
      current.account === "" ||
      current.account === input.account ||
      (yield* accountOf(current.account))?.account === input.account;
    const wanted = current.copy !== "none" && input.kind !== "plus" && isChosen;
    log.set({ new_book: { asin: input.asin, wanted } });
    if (!wanted) {
      return { started: false };
    }
    // The buyer by connect's id: a name can be another account's since.
    const buyer = yield* accountOf(input.account);
    const whose =
      buyer === undefined
        ? undefined
        : { ...buyer, marketplace: input.marketplace };
    if (whose === undefined) {
      log.set({ new_book: { buyer_known: false } });
      return { started: false };
    }
    // A book taken out stays out, one taken out meanwhile too; its copy for this account and
    // marketplace, ready or under way, is left as it is, and so is another account's copy still
    // under way or being tried.
    const isLeft = (since: Entry | undefined) =>
      since !== undefined &&
      (since.status === "skipped" ||
        (isFor(since, whose)
          ? since.status !== "failed"
          : since.status !== "ready" && startedFor(since) !== undefined));
    const { before } = yield* change(input.asin, (since) =>
      since !== undefined && isLeft(since)
        ? since
        : {
            account: whose.account,
            account_id: whose.accountId,
            asin: input.asin,
            ...keeping(since),
            marketplace: input.marketplace,
            status: "copying",
            title: input.title,
            tried_at: now(),
          }
    );
    if (isLeft(before)) {
      log.set({ new_book: { buyer_known: true } });
      return { started: false };
    }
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
