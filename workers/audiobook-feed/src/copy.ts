// Putting books into the feeds, on Audible's primitives: `audible::book::download` makes the copy
// in storage and this worker records it as a book of the feeds, with the account (connect's
// `account_id`, and its name for a person) and the marketplace it was made for. A copy takes
// minutes, and runs on in the audible worker after a call answers `working`, so a book stays
// `copying` until a later call (the next sync, or the person asking again) finds it done.

import { APP_SERVICE, downloadBook } from "audible/contracts";
import { getAccount } from "connect/contracts";
import { Effect, Option } from "effect";
import type { KeyValueStore } from "effect/persistence";
import { call, CallFailed, EvlogLogger, saidOnce } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { CopyFailed } from "./contracts.ts";
import type { Book, BookMarketplace, Entry } from "./contracts.ts";
import { saidOf } from "./copy-said.ts";
import { bookFeedUrl } from "./routes.ts";
import { settings } from "./settings.ts";
import { entry, save } from "./store.ts";

export const now = () => new Date().toISOString();

/** The feed address of a ready book, added to its record for whoever reads it. */
export const withFeed = (value: Entry, privateAddress: string): Entry =>
  value.status === "ready"
    ? { ...value, feed: bookFeedUrl(privateAddress, value.asin) }
    : value;

/**
 * Connect's id of the Audible account a copy is for (the one named, or the default), if connect
 * gives one. Without it no ready book is reused: the copy is asked of the audible worker.
 */
const accountIdOf = (account: string | undefined) =>
  call(
    getAccount,
    account === undefined
      ? { service: APP_SERVICE }
      : { account, service: APP_SERVICE }
  ).pipe(
    saidOnce("connect's id of the Audible account", { say: "kind" }),
    Effect.map((found) =>
      Option.isSome(found) ? found.value.account_id : undefined
    )
  );

/**
 * Whether a book's record is already the copy asked for: ready, made for the same account by
 * connect's id and in the same marketplace. A record from before accounts were kept on it never is.
 */
const isTheCopy = (
  known: Entry,
  account: string | undefined,
  marketplace: BookMarketplace
) =>
  known.status === "ready" &&
  known.account_id !== undefined &&
  known.marketplace === marketplace
    ? accountIdOf(account).pipe(Effect.map((id) => id === known.account_id))
    : Effect.succeed(false);

/**
 * Copy one book, or look at the copy under way: ready, still copying, or failed. A failure is
 * recorded on the book and returned as CopyFailed.
 */
export const copy = (
  asin: string,
  wait: number,
  account?: string,
  marketplace?: BookMarketplace
) =>
  Effect.gen(function* copying() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const known = yield* entry(asin);
    const who =
      account ?? (current.account === "" ? undefined : current.account);
    // The book's own marketplace: the one given, else the one saved with it, else us.
    const where = marketplace ?? known?.marketplace ?? "us";
    if (known !== undefined && (yield* isTheCopy(known, who, where))) {
      return withFeed(known, current.privateAddress);
    }
    log.set({ copy: { reused: false } });
    const placed = (value: Entry): Entry => ({ ...value, marketplace: where });
    const answer = yield* call(downloadBook, {
      asin,
      marketplace: where,
      wait_seconds: wait,
      ...(who === undefined ? {} : { account: who }),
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
          save(
            placed({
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
      return yield* save(
        placed({
          asin,
          status: "copying",
          title: known?.title ?? asin,
          tried_at: now(),
        })
      );
    }
    const book: Book = {
      added_at: known?.book?.added_at ?? now(),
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
    const ready = yield* save(
      placed({
        account: answer.account,
        account_id: answer.account_id,
        asin,
        book,
        status: "ready",
        title: book.title,
        tried_at: now(),
      })
    );
    return withFeed(ready, current.privateAddress);
  });

export type Copying = Effect.Effect<Entry, CopyFailed | CallFailed, IIIWorker>;
