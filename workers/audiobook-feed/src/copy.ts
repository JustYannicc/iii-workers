// Putting books into the feeds, on Audible's primitives: `audible::book::download` makes the copy
// in storage and this worker records it as a book of the feeds. A copy takes minutes, and runs on
// in the audible worker after a call answers `working`, so a book stays `copying` until a later
// call (the next sync, or the person asking again) finds it done.

import { downloadBook } from "audible/contracts";
import { Effect } from "effect";
import type { KeyValueStore } from "effect/persistence";
import { call, CallFailed, EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { CopyFailed } from "./contracts.ts";
import type { Book, BookMarketplace, Entry } from "./contracts.ts";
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
    if (known?.status === "ready") {
      return withFeed(known, current.privateAddress);
    }
    const who =
      account ?? (current.account === "" ? undefined : current.account);
    // The book's own marketplace: the one given, else the one saved with it, else us.
    const where = marketplace ?? known?.marketplace;
    const placed = (value: Entry): Entry =>
      where === undefined ? value : { ...value, marketplace: where };
    const asked = {
      asin,
      wait_seconds: wait,
      ...(who === undefined ? {} : { account: who }),
    };
    const answer = yield* call(
      downloadBook,
      where === undefined ? asked : { ...asked, marketplace: where }
    ).pipe(
      // Any failure is recorded on the book with its reason, so the book shows failed and why,
      // stops taking a place among the copies under way, and a sync an hour later tries it again: what
      // the audible worker answers with (Audible refusing, a sign-in that needs the person,
      // connect away) as CopyFailed, and the call itself failing (the audible worker not
      // running) passed on as it is, which would otherwise leave the book copying with no reason.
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
              reason:
                error instanceof CallFailed
                  ? `the audible worker did not answer: ${error.message}`
                  : error.message,
              status: "failed",
              title: known?.title ?? asin,
              tried_at: now(),
            })
          ).pipe(
            Effect.andThen(
              Effect.fail(
                error instanceof CallFailed
                  ? error
                  : new CopyFailed({ asin, reason: error.message })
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
