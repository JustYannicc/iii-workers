// Putting books into the feeds, on Audible's primitives: `audible::book::download` makes the copy
// in storage and this worker records it as a book of the feeds, with the account (connect's
// `account_id`, and its name for a person) and the marketplace it was made for (src/whose.ts). A
// copy takes minutes, and runs on in the audible worker after a call answers `working`, so a book
// stays `copying` until a later call (the next sync, or the person asking again) finds it done.
// The feeds hold one record per ASIN: a copy for another account or marketplace replaces it, but
// never one still under way for another, which only its own account resumes.

import { downloadBook } from "audible/contracts";
import { Effect } from "effect";
import type { KeyValueStore } from "effect/persistence";
import { call, CallFailed, EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { CopyFailed } from "./contracts.ts";
import type { Book, Entry } from "./contracts.ts";
import { saidOf } from "./copy-said.ts";
import { hadOf, keeping } from "./kept.ts";
import { bookFeedUrl } from "./routes.ts";
import { settings } from "./settings.ts";
import { entry, save } from "./store.ts";
import { accountOf, isFor, startedFor } from "./whose.ts";
import type { Whose } from "./whose.ts";

export const now = () => new Date().toISOString();

/** The feed address of a ready book, added to its record for whoever reads it. */
export const withFeed = (value: Entry, privateAddress: string): Entry =>
  value.status === "ready"
    ? { ...value, feed: bookFeedUrl(privateAddress, value.asin) }
    : value;

/** Why a copy did not start, in the feed's own words: never an account's name or connect's. */
export const NO_ACCOUNT_ID =
  "connect gave no id for the Audible account, so its copy cannot be kept apart from another's";
export const OTHERS_UNDER_WAY =
  "a copy of this book for another account or marketplace is under way";

/**
 * Records how a copy went, unless the book was taken out while it ran: then it stays out. It keeps
 * the finished book for when it is wanted again, but never in the place of one the feeds had.
 */
const saveUnlessTakenOut = (value: Entry) =>
  Effect.gen(function* saving() {
    const since = yield* entry(value.asin);
    if (since?.status !== "skipped") {
      return yield* save(value);
    }
    return value.status === "ready" && since.book === undefined
      ? yield* save({ ...value, status: "skipped" })
      : since;
  });

/**
 * Copy one book for exactly this account and marketplace, or look at its copy under way: ready,
 * still copying, or failed. A failure is recorded on the book and returned as CopyFailed. Without
 * an account connect gives an id for, nothing is copied or recorded.
 */
export const copy = (asin: string, wait: number, whose: Whose | undefined) =>
  Effect.gen(function* copying() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const known = yield* entry(asin);
    if (whose === undefined) {
      return yield* new CopyFailed({ asin, reason: NO_ACCOUNT_ID });
    }
    if (known?.status === "ready" && isFor(known, whose)) {
      return withFeed(known, current.privateAddress);
    }
    // Another account's copy under way is that account's to finish; a record from before
    // accounts were kept on it belongs to nobody and is replaced.
    if (
      known?.status === "copying" &&
      known.account_id !== undefined &&
      !isFor(known, whose)
    ) {
      log.set({ copy: { asin, held: "another account's copy is under way" } });
      return yield* new CopyFailed({ asin, reason: OTHERS_UNDER_WAY });
    }
    // Until there is a new copy, what the feeds had stays beside it: nothing is lost if none comes.
    const trying = (value: Entry): Entry => ({
      ...placed(value),
      ...keeping(known),
    });
    const placed = (value: Entry): Entry => ({
      ...value,
      account: whose.account,
      account_id: whose.accountId,
      marketplace: whose.marketplace,
    });
    const answer = yield* call(downloadBook, {
      account: whose.account,
      asin,
      marketplace: whose.marketplace,
      wait_seconds: wait,
    }).pipe(
      // Any failure is recorded on the book with the feed's own sentence for it (src/copy-said.ts),
      // never words of Audible's or an address, so the book shows failed and why, stops taking a
      // place among the copies under way, and a sync an hour later tries it again: what the
      // audible worker answers with (Audible refusing, a sign-in that needs the person, connect
      // away) as CopyFailed, and the call itself failing (the audible worker not running) passed
      // on as it is, which would otherwise leave the book copying with no reason.
      Effect.catch(
        (
          error
        ): Effect.Effect<
          never,
          CallFailed | CopyFailed,
          KeyValueStore.KeyValueStore
        > =>
          saveUnlessTakenOut(
            trying({
              asin,
              reason: saidOf(error),
              status: "failed",
              title: known?.title ?? asin,
              tried_at: now(),
            })
          ).pipe(
            Effect.andThen(
              Effect.fail(
                error instanceof CallFailed
                  ? error
                  : new CopyFailed({ asin, reason: saidOf(error) })
              )
            )
          )
      )
    );
    log.set({ copy: { asin, status: answer.status } });
    if (answer.status === "working") {
      return yield* saveUnlessTakenOut(
        trying({
          asin,
          status: "copying",
          title: known?.title ?? asin,
          tried_at: now(),
        })
      );
    }
    const book: Book = {
      added_at: hadOf(known)?.book.added_at ?? now(),
      asin,
      authors: answer.authors,
      chapters: answer.chapters,
      files: [
        {
          bucket: answer.file.bucket,
          bytes: answer.bytes,
          content_type: answer.content_type,
          duration_ms: answer.runtime_ms,
          key: answer.file.key,
        },
      ],
      narrators: answer.narrators,
      title: answer.title,
      ...(answer.cover ? { cover: answer.cover } : {}),
      ...(answer.summary !== undefined && answer.summary !== ""
        ? { summary: answer.summary }
        : {}),
    };
    // The audible worker's own word on whose copy it is, in case the name moved meanwhile.
    const ready = yield* saveUnlessTakenOut({
      ...placed({
        asin,
        book,
        status: "ready",
        title: book.title,
        tried_at: now(),
      }),
      account: answer.account,
      account_id: answer.account_id,
    });
    return withFeed(ready, current.privateAddress);
  });

/**
 * Copy one book for the account a caller names (else the setting's, else the default) in a
 * marketplace (us unless given): the account by connect's id, asked once here.
 */
export const copyAsked = (
  asin: string,
  wait: number,
  account: string | undefined,
  marketplace: Entry["marketplace"]
) =>
  Effect.gen(function* asked() {
    const current = yield* settings.get;
    const found = yield* accountOf(
      account ?? (current.account === "" ? undefined : current.account)
    );
    return yield* copy(
      asin,
      wait,
      found === undefined
        ? undefined
        : { ...found, marketplace: marketplace ?? "us" }
    );
  });

/**
 * Look again at an unfinished copy, for exactly the account and marketplace it was started for:
 * only while its name still stands for the same account in connect. A record without them, or
 * whose name is now another account's or none, is left as it is.
 */
export const resume = (record: Entry) =>
  Effect.gen(function* resuming() {
    const log = yield* EvlogLogger;
    const whose = startedFor(record);
    const standsFor =
      whose === undefined ? undefined : yield* accountOf(whose.account);
    if (whose === undefined || standsFor?.accountId !== whose.accountId) {
      log.set({ copy: { asin: record.asin, resumed: false } });
      return record;
    }
    return yield* copy(record.asin, 0, whose);
  });

export type Copying = Effect.Effect<Entry, CopyFailed | CallFailed, IIIWorker>;
