// The sync: what the schedule runs. It looks again at the copies under way and the failed ones,
// each only for the account and marketplace it was started for, and with the copy setting all
// copies the sync account's books not yet copied for it, by connect's id of that account.
import { listLibrary } from "audible/contracts";
import { Effect } from "effect";
import { call, EvlogLogger, implement, saidOnce } from "iii-effect";

import { sync } from "./contracts.ts";
import type { BookMarketplace, Entry } from "./contracts.ts";
import { copy, now, resume } from "./copy.ts";
import { keeping } from "./kept.ts";
import { settings } from "./settings.ts";
import { change, entries } from "./store.ts";
import { accountOf, isFor, startedFor } from "./whose.ts";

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

/** The account a sync copies for, by connect's id, resolved once per sync. */
interface SyncAccount {
  readonly account: string;
  readonly accountId: string;
}

/**
 * Whether a book the sync's account owns still needs its copy: no record, or a record of another
 * account or marketplace that is done with (ready, or from before accounts were kept). One taken
 * out stays out, and another account's copy still under way or being tried is that account's.
 */
const needsCopy = (
  record: Entry | undefined,
  owner: SyncAccount,
  marketplace: BookMarketplace
) => {
  if (record === undefined) {
    return true;
  }
  if (record.status === "skipped" || isFor(record, { ...owner, marketplace })) {
    return false;
  }
  return record.status === "ready" || startedFor(record) === undefined;
};

/**
 * Which books to copy now: those under way first, then failed ones, each only for the account and
 * marketplace it was started for, then (for `all`) the sync account's books not copied for it.
 */
const due = (
  known: readonly Entry[],
  owned:
    | readonly { asin: string; marketplace: BookMarketplace; title: string }[]
    | undefined,
  owner: SyncAccount | undefined
) => {
  const byAsin = new Map(known.map((each) => [each.asin, each]));
  const resumable = known.filter((each) => startedFor(each) !== undefined);
  const copying = resumable.filter((each) => each.status === "copying");
  const failed = resumable.filter(
    (each) =>
      each.status === "failed" &&
      Date.now() - Date.parse(each.tried_at ?? "") > FAILED_AGAIN_MS
  );
  const missing =
    owner === undefined
      ? []
      : (owned ?? []).filter((book) =>
          needsCopy(byAsin.get(book.asin), owner, book.marketplace)
        );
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
    // Who the library is, by connect's id, once for the whole comparison.
    const owner = owned === undefined ? undefined : yield* accountOf(account);
    const { copying, failed, missing } = due(known, owned, owner);
    // At most parallelCopies copies at a time: one already copying takes a place.
    const room = Math.max(0, current.parallelCopies - copying.length);
    const retried = failed.slice(0, room);
    const fresh =
      owner === undefined
        ? []
        : missing.slice(0, room - retried.length).map((book) => ({
            book,
            whose: { ...owner, marketplace: book.marketplace },
          }));
    const begun: typeof fresh = [];
    for (const each of fresh) {
      const { book, whose } = each;
      // From the record as it is now: the library took a while, and a book may have been taken out
      // meanwhile.
      const { before } = yield* change(book.asin, (since) =>
        since !== undefined && !needsCopy(since, whose, whose.marketplace)
          ? since
          : {
              account: whose.account,
              account_id: whose.accountId,
              asin: book.asin,
              ...keeping(since),
              marketplace: whose.marketplace,
              status: "copying",
              title: book.title,
              tried_at: now(),
            }
      );
      if (needsCopy(before, whose, whose.marketplace)) {
        begun.push(each);
      }
    }
    const started = [
      ...[...copying, ...retried].map((each) => each.asin),
      ...begun.map(({ book }) => book.asin),
    ];
    // Each call starts its copy, or looks at it, and answers at once, for exactly the account and
    // marketplace on the book's record: an unfinished one only for the account it was started
    // for. A failure is on the book's record (copy() keeps it there), and said once per change on
    // this sync's wide event.
    yield* Effect.forEach(
      [
        ...[...copying, ...retried].map((record) => ({
          asin: record.asin,
          run: resume(record),
        })),
        ...begun.map(({ book, whose }) => ({
          asin: book.asin,
          run: copy(book.asin, 0, whose),
        })),
      ],
      ({ asin, run }) => run.pipe(saidOnce(`copy of ${asin}`), Effect.asVoid),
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
        owner_known: owner !== undefined,
        started: started.length,
        waiting: missing.length - begun.length,
      },
    });
    return result;
  })
);
