// Reading a feed that is kept: ask its host, compare what came with what is known, and write the
// difference in one transaction. A feed read for the first time, or again after it was
// unfollowed, only records what there is; after that, an episode not seen before is fresh, and
// podcasts::on-episode reports it.
import { Clock, Effect, Option, Redacted } from "effect";
import { EvlogLogger } from "iii-effect";

import { keysIn } from "./addresses.ts";
import { addressOf, askHost, kept } from "./ask-host.ts";
import { compared, feedFields, listedNow, showId } from "./episode-row.ts";
import type { Changes, Writing } from "./episode-row.ts";
import { knownEpisodes, unlist, writeEpisodes } from "./episode-store.ts";
import { FeedRefused, NoSuchFeed } from "./errors.ts";
import { feedAt, feedById, feedClaimed, updateFeed } from "./feed-store.ts";
import type { Claim, FeedRow } from "./feed-store.ts";
import type { Address } from "./fetch-feed.ts";
import { alikesOf, knownMarks, markFor } from "./marks.ts";
import type { Mark } from "./marks.ts";
import {
  announcesMove,
  keepWhileThere,
  mayMove,
  placeOf,
  provenMove,
} from "./place.ts";
import type { ReadFeed } from "./read-feed.ts";
import { settings } from "./settings.ts";
import { together } from "./tables.ts";

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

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

/** What a feed says it is, for finding it among those kept. */
export const claimOf = (
  { isPrivate, mark }: Writing,
  marks: readonly Mark[],
  feed: ReadFeed
): Claim => ({
  // Where a private feed says it lives is mostly the public one's address.
  alikes: isPrivate
    ? []
    : alikesOf(
        marks,
        [feed.self, feed.movedTo].filter((each) => each !== undefined)
      ),
  episodes: feed.episodes.slice(0, 50).map(({ guid }) => mark(guid)),
  isPrivate,
  showId: showId({ isPrivate, mark }, feed),
});

const NOTHING = { changed: 0, new: 0 };
const UNCHANGED: Changes = { added: [], changed: [], gone: [] };

/** Reads one feed and keeps what changed. Its failure is recorded by `refreshed`. */
const readKept = (row: FeedRow) =>
  Effect.gen(function* reading() {
    const { new_within_days, refresh_minutes } = yield* settings.get;
    const address = yield* addressOf(row);
    const from = Redacted.value(address);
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
      return NOTHING;
    }
    const { digest, feed, movedTo, validators } = answer.value;
    const isPrivate = row.private === 1;
    const mark = yield* markFor(isPrivate);
    const marks = yield* knownMarks;
    const writing = writingOf(row.id, isPrivate, address, mark);
    const announced = movedTo ?? (yield* provenMove(row, feed));
    const to = mayMove(row, from, announced);
    // Followed already under the address it moved to, or, read for the first time, as another
    // feed: one of the two is enough, or each of its episodes would be reported twice.
    const other =
      (announced === undefined
        ? undefined
        : yield* feedAt(alikesOf(marks, [announced]), row.id)) ??
      (row.checked_ms === null
        ? yield* feedClaimed(claimOf(writing, marks, feed), row.id)
        : undefined);
    if (other?.followed === 1) {
      yield* updateFeed(row.id, {
        followed: 0,
        problem: "same_show",
        problem_ms: nowMs,
      });
      return NOTHING;
    }
    const place = to === undefined ? {} : placeOf(row.id, to, isPrivate, mark);
    // Asked in full again until the move it announces is proven, however long its text stays.
    const waiting = to === undefined && announcesMove(row, feed);
    const reports = row.checked_ms !== null && row.followed === 1;
    const oldest = nowMs - new_within_days * DAY_MS;
    const unchanged = digest === row.digest;
    const now = (unchanged ? [] : feed.episodes).map((episode) =>
      listedNow(writing, episode, {
        fresh: reports && (episode.publishedMs ?? nowMs) >= oldest,
        nowMs,
      })
    );
    const difference = yield* together(
      Effect.gen(function* writingDifference() {
        // Removed or moved while its host was asked: what came is not written over that.
        const { alike } = yield* feedById(row.id);
        if (alike !== row.alike) {
          return;
        }
        const found = unchanged
          ? UNCHANGED
          : compared(now, yield* knownEpisodes(row.id));
        yield* writeEpisodes([...found.added, ...found.changed]);
        yield* unlist(found.gone);
        yield* updateFeed(row.id, {
          ...feedFields(writing, feed),
          ...well,
          ...place,
          ...kept(isPrivate, waiting ? {} : validators),
          digest: waiting ? null : digest,
        });
        return found;
      })
    );
    if (difference === undefined) {
      return NOTHING;
    }
    if (to !== undefined && isPrivate) {
      yield* keepWhileThere(row.id, to);
    }
    (yield* EvlogLogger).set({
      podcasts: {
        changed: difference.changed.length,
        gone: difference.gone.length,
        moved: to !== undefined,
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
      failure instanceof NoSuchFeed
        ? Effect.void
        : Effect.gen(function* keepProblem() {
            const { refresh_minutes } = yield* settings.get;
            const nowMs = yield* Clock.currentTimeMillis;
            const refused = failure instanceof FeedRefused;
            yield* updateFeed(row.id, {
              failures: row.failures + 1,
              next_ms:
                nowMs +
                nextTry(
                  row,
                  refresh_minutes * MINUTE_MS,
                  refused ? failure.retry_after_seconds : undefined
                ),
              problem: refused ? failure.reason : "not_kept",
              problem_ms: row.problem_ms ?? nowMs,
            });
            // The first failure is the one to tell of, also when this cannot be written either.
          }).pipe(Effect.ignore)
    )
  );
