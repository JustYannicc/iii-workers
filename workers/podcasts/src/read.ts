// Reading a feed that is kept: ask its host, compare what came with what is known, and write the
// difference in one transaction. A feed read for the first time, or again after it was
// unfollowed, only records what there is; after that, an episode not seen before is fresh, and
// podcasts::on-episode reports it.
import { Clock, Effect, Option, Redacted } from "effect";
import { EvlogLogger } from "iii-effect";

import { keepAddress, keptAddress, keysIn, ownName } from "./addresses.ts";
import { compared, episodeRow, feedFields } from "./episode-row.ts";
import type { Writing } from "./episode-row.ts";
import { knownEpisodes, unlist, writeEpisodes } from "./episode-store.ts";
import { FeedRefused } from "./errors.ts";
import { feedById, feedLike, updateFeed } from "./feed-store.ts";
import type { FeedRow } from "./feed-store.ts";
import { Fetcher } from "./fetch-feed.ts";
import type { Address, Validators } from "./fetch-feed.ts";
import { alikeOf, alikesOf, digestOf, knownMarks, markFor } from "./marks.ts";
import type { Mark } from "./marks.ts";
import { readFeed } from "./read-feed.ts";
import type { ReadFeed } from "./read-feed.ts";
import { settings } from "./settings.ts";
import { together } from "./tables.ts";

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** What a host sent, read: the feed, or that it has not changed. */
export const askHost = (
  address: Redacted.Redacted<Address>,
  validators?: Validators
) =>
  Effect.gen(function* asking() {
    const fetcher = yield* Fetcher;
    const { largest_feed_megabytes, timeout_seconds } = yield* settings.get;
    const fetched = yield* fetcher.fetch(
      address,
      { mostBytes: largest_feed_megabytes * 1e6, seconds: timeout_seconds },
      validators
    );
    if (fetched.kind === "unchanged") {
      return Option.none();
    }
    const host = new URL(fetched.at).hostname;
    const feed = yield* Effect.try({
      // The parser's words can quote the feed, so only the fact is kept.
      catch: () => new FeedRefused({ host, reason: "not_a_feed" }),
      try: () => readFeed(fetched.text, fetched.at),
    });
    // A host that sends an empty feed for a while must not empty what is kept.
    return feed.episodes.length === 0
      ? yield* new FeedRefused({ host, reason: "nothing_to_play" })
      : Option.some({ ...fetched, digest: digestOf(fetched.text), feed });
  });

/** How a feed's words are written: a private one's without its addresses. */
export const writingOf = (
  feedId: string,
  isPrivate: boolean,
  address: Redacted.Redacted<Address>,
  mark: Mark
): Writing => ({
  feedId,
  isPrivate,
  keys: isPrivate ? keysIn(Redacted.value(address)) : [],
  mark,
});

export const addressOf = (row: FeedRow) =>
  row.secret === null
    ? Effect.succeed(Redacted.make<Address>({ url: row.address ?? "" }))
    : keptAddress(row.secret);

/**
 * Where a public feed says it lives now, once that address was read and is the same show: it has
 * an episode this feed has. What a feed merely claims never moves it.
 */
const provenMove = (row: FeedRow, feed: ReadFeed) =>
  Effect.gen(function* proving() {
    const { movedTo } = feed;
    if (
      row.private === 1 ||
      movedTo === undefined ||
      alikeOf(digestOf, movedTo) === row.alike
    ) {
      return;
    }
    const there = yield* askHost(Redacted.make({ url: movedTo })).pipe(
      Effect.orElseSucceed(() => Option.none())
    );
    const guids = new Set(feed.episodes.map(({ guid }) => guid));
    return Option.exists(there, (read) =>
      read.feed.episodes.some(({ guid }) => guids.has(guid))
    )
      ? movedTo
      : undefined;
  });

/** The fields that make a feed read from another address from now on. */
const movedFields = (row: FeedRow, address: Address, to: string | undefined) =>
  Effect.gen(function* moving() {
    if (
      to === undefined ||
      (address.url.startsWith("https:") && !to.startsWith("https:"))
    ) {
      return {};
    }
    // Two feeds never become one by moving: the other is followed already.
    const there = yield* feedLike(
      row.private === 1,
      undefined,
      alikesOf(yield* knownMarks, [to])
    );
    if (there !== undefined && there.id !== row.id) {
      return {};
    }
    const mark = yield* markFor(row.private === 1);
    const place = { alike: alikeOf(mark, to), host: new URL(to).hostname };
    if (row.private === 0) {
      return { ...place, address: to };
    }
    // An address the person keeps under a name of their own is theirs to change.
    if (row.secret !== ownName(row.id)) {
      return {};
    }
    yield* keepAddress(row.id, Redacted.make({ ...address, url: to }));
    return place;
  });

/** Reads one feed and keeps what changed. Its failure is recorded by `refreshed`. */
const readKept = (row: FeedRow) =>
  Effect.gen(function* reading() {
    const { new_within_days, refresh_minutes } = yield* settings.get;
    const address = yield* addressOf(row);
    const answer = yield* askHost(address, {
      etag: row.etag ?? undefined,
      lastModified: row.last_modified ?? undefined,
    });
    const nowMs = yield* Clock.currentTimeMillis;
    const well = {
      checked_ms: nowMs,
      failures: 0,
      next_ms: nowMs + refresh_minutes * MINUTE_MS,
      problem: null,
      problem_ms: null,
    };
    if (Option.isNone(answer)) {
      yield* updateFeed(row.id, well);
      return { changed: 0, new: 0 };
    }
    const { digest, feed, movedTo, validators } = answer.value;
    const unchanged = digest === row.digest;
    const place = yield* movedFields(
      row,
      Redacted.value(address),
      movedTo ?? (unchanged ? undefined : yield* provenMove(row, feed))
    );
    if (unchanged) {
      yield* updateFeed(row.id, { ...well, ...place });
      return { changed: 0, new: 0 };
    }
    const isPrivate = row.private === 1;
    const writing = writingOf(
      row.id,
      isPrivate,
      address,
      yield* markFor(isPrivate)
    );
    const reports = row.checked_ms !== null;
    const oldest = nowMs - new_within_days * DAY_MS;
    const now = feed.episodes.map((episode) =>
      episodeRow(writing, episode, {
        fresh: reports && (episode.publishedMs ?? nowMs) >= oldest,
        nowMs,
      })
    );
    const difference = yield* together(
      Effect.gen(function* writingDifference() {
        // Removed while its host was asked: nothing of it is written back.
        yield* feedById(row.id);
        const found = compared(now, yield* knownEpisodes(row.id));
        yield* writeEpisodes([...found.added, ...found.changed]);
        yield* unlist(found.gone);
        yield* updateFeed(row.id, {
          ...feedFields(writing, feed),
          ...well,
          ...place,
          digest,
          etag: validators.etag ?? null,
          last_modified: validators.lastModified ?? null,
        });
        return found;
      })
    );
    (yield* EvlogLogger).set({
      podcasts: {
        changed: difference.changed.length,
        gone: difference.gone.length,
        moved: "alike" in place,
        new: difference.added.length,
        skipped: feed.skipped,
      },
    });
    return { changed: difference.changed.length, new: difference.added.length };
  });

/** When a feed that could not be read is tried again: later each time, a day at most. */
const nextTry = (
  { failures }: FeedRow,
  everyMs: number,
  askedSeconds: number | undefined
) =>
  Math.min(
    DAY_MS,
    Math.max(everyMs * 2 ** Math.min(failures, 10), (askedSeconds ?? 0) * 1000)
  );

/** Reads one feed; why it could not be is kept with it, and it is tried again later. */
export const refreshed = (row: FeedRow) =>
  readKept(row).pipe(
    Effect.tapError((failure) =>
      failure instanceof FeedRefused
        ? Effect.gen(function* keepProblem() {
            const { refresh_minutes } = yield* settings.get;
            const nowMs = yield* Clock.currentTimeMillis;
            yield* updateFeed(row.id, {
              failures: row.failures + 1,
              next_ms:
                nowMs +
                nextTry(
                  row,
                  refresh_minutes * MINUTE_MS,
                  failure.retry_after_seconds
                ),
              problem: failure.reason,
              problem_ms: row.problem_ms ?? nowMs,
            });
          })
        : Effect.void
    )
  );
