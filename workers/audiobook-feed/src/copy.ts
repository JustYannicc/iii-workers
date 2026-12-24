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
import { hadOf, haveSame, keeping } from "./kept.ts";
import { bookFeedUrl } from "./routes.ts";
import { settings } from "./settings.ts";
import { change, entry } from "./store.ts";
import { accountOf, isFor, startedFor, waitsFor } from "./whose.ts";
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

export const NOT_ITS_ACCOUNT =
  "connect does not give the Audible account this book was copied for under its name; name the account to copy it for";

/**
 * Records how a copy went, while the book's record still waits for it: one that was put back,
 * imported or copied for somebody else meanwhile stays as it is. One that was taken out stays out;
 * it keeps the finished book for when it is wanted again, but never in the place of one the feeds
 * had.
 */
const ended = (
  asin: string,
  whose: Whose,
  outcome: (since: Entry | undefined) => Entry
) =>
  change(asin, (since) => {
    if (since?.status === "skipped" && since.book === undefined) {
      const value = outcome(since);
      return value.status === "ready" ? { ...value, status: "skipped" } : since;
    }
    // A copy begins by making a record and none ever goes, so there is one.
    return since === undefined || waitsFor(since, whose)
      ? outcome(since)
      : since;
  }).pipe(Effect.map(({ after }) => after));

/**
 * Whether the book was put back, imported or taken out since a call by hand read its record: that
 * is the later word, and the call copies nothing.
 */
const movedOn = (since: Entry | undefined, read: Entry | undefined) =>
  !haveSame(since, read) ||
  ((since?.status === "ready" || since?.status === "skipped") &&
    since.status !== read?.status);

/** Who asks for a copy: a person, by a call that read the book's record, or the worker itself. */
interface ByHand {
  readonly read: Entry | undefined;
}

/**
 * Copy one book for exactly this account and marketplace, or look at its copy under way: ready,
 * still copying, or failed. The record says `copying` before Audible is asked, so nobody takes the
 * book for one nothing happens to. A failure is recorded on the book and returned as CopyFailed.
 * Without an account connect gives an id for, nothing is copied or recorded. The worker's own calls
 * copy only while the record waits for this copy, and one `byHand` only while the record is the one
 * that call read: a book imported, put back or taken out since is left alone.
 */
export const copy = (
  asin: string,
  wait: number,
  whose: Whose | undefined,
  byHand?: ByHand
) =>
  Effect.gen(function* copying() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    if (whose === undefined) {
      return yield* new CopyFailed({ asin, reason: NO_ACCOUNT_ID });
    }
    const placed = (value: Entry): Entry => ({
      ...value,
      account: whose.account,
      account_id: whose.accountId,
      marketplace: whose.marketplace,
    });
    // Until there is a new copy, what the feeds had stays beside it: nothing is lost if none comes.
    const trying =
      (value: Pick<Entry, "reason" | "status">) =>
      (since: Entry | undefined): Entry => ({
        ...placed({
          asin,
          ...value,
          title: since?.title ?? asin,
          tried_at: now(),
        }),
        ...keeping(since),
      });
    /** Whether the record is one this copy leaves alone, or looks at instead of beginning. */
    const isLeft = (since: Entry | undefined) =>
      since !== undefined &&
      (((since.status === "ready" || since.status === "copying") &&
        isFor(since, whose)) ||
        // Another account's copy under way is that account's to finish; a record from before
        // accounts were kept on it belongs to nobody and is replaced.
        (since.status === "copying" && since.account_id !== undefined) ||
        (byHand === undefined
          ? !waitsFor(since, whose)
          : movedOn(since, byHand.read)));
    const { after: known } = yield* change(asin, (since) =>
      since !== undefined && isLeft(since)
        ? since
        : trying({ status: "copying" })(since)
    );
    if (known.status !== "copying") {
      return withFeed(known, current.privateAddress);
    }
    if (!isFor(known, whose)) {
      log.set({ copy: { asin, held: "another account's copy is under way" } });
      return yield* new CopyFailed({ asin, reason: OTHERS_UNDER_WAY });
    }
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
          IIIWorker | KeyValueStore.KeyValueStore
        > =>
          ended(
            asin,
            whose,
            trying({ reason: saidOf(error), status: "failed" })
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
      const under = yield* ended(asin, whose, trying({ status: "copying" }));
      return withFeed(under, current.privateAddress);
    }
    const ready = yield* ended(asin, whose, (since) => {
      const book: Book = {
        added_at: hadOf(since)?.book.added_at ?? now(),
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
      return {
        ...placed({
          asin,
          book,
          status: "ready",
          title: book.title,
          tried_at: now(),
        }),
        // The audible worker's own word on whose copy it is, in case the name moved meanwhile.
        account: answer.account,
        account_id: answer.account_id,
      };
    });
    return withFeed(ready, current.privateAddress);
  });

/** What a caller names of the copy they want. */
export interface Asked {
  readonly account?: string | undefined;
  readonly marketplace?: Entry["marketplace"];
}

/**
 * For whom a call by hand copies: the account it names, else, for a book taken out or failed, the
 * one it was copied for, else the setting's or the default. The marketplace goes with the account:
 * the one kept for it, else the book's, else us.
 */
const wantedFor = (asin: string, asked: Asked, known: Entry | undefined) =>
  Effect.gen(function* findingWhose() {
    const { account: usual } = yield* settings.get;
    const kept = [startedFor(hadOf(known)), startedFor(known)].filter(
      (each) => each !== undefined
    );
    const isOut = known?.status === "skipped" || known?.status === "failed";
    const own = isOut && asked.account === undefined ? kept.at(0) : undefined;
    const name = asked.account ?? own?.account ?? usual;
    const found = yield* accountOf(name === "" ? undefined : name);
    if (own !== undefined && found?.accountId !== own.accountId) {
      return yield* new CopyFailed({ asin, reason: NOT_ITS_ACCOUNT });
    }
    const its = kept.find(({ accountId }) => accountId === found?.accountId);
    const marketplace =
      asked.marketplace ?? (its ?? kept.at(0))?.marketplace ?? "us";
    return found === undefined ? undefined : { ...found, marketplace };
  });

/** Copy one book by hand: `known` is its record as the call found it. */
export const copyAsked = (
  asin: string,
  wait: number,
  asked: Asked,
  known: Entry | undefined
) =>
  Effect.gen(function* copyingAsked() {
    const whose = yield* wantedFor(asin, asked, known);
    return yield* copy(asin, wait, whose, { read: known });
  });

/**
 * Look again at an unfinished copy, for exactly the account and marketplace it was started for:
 * only while its name still stands for the same account in connect and the record still waits for
 * it. A record without them, or whose name is now another account's or none, is left as it is.
 */
export const resume = (record: Entry) =>
  Effect.gen(function* resuming() {
    const log = yield* EvlogLogger;
    const whose = startedFor(record);
    const standsFor =
      whose === undefined ? undefined : yield* accountOf(whose.account);
    // Read again: the book may have been put back, taken out or imported since the sync looked.
    const since = yield* entry(record.asin);
    if (
      whose === undefined ||
      standsFor?.accountId !== whose.accountId ||
      !waitsFor(since, whose)
    ) {
      log.set({ copy: { asin: record.asin, resumed: false } });
      return since ?? record;
    }
    return yield* copy(record.asin, 0, whose);
  });

export type Copying = Effect.Effect<Entry, CopyFailed | CallFailed, IIIWorker>;
