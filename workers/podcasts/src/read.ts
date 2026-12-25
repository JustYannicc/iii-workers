// Reading a feed that is kept: ask its host, compare what came with what is known, and write the
// difference in one transaction. A feed read for the first time, or again after it was
// unfollowed, only records what there is; after that, an episode not seen before is fresh, and
// podcasts::on-episode reports it.
import { Clock, Effect, Option, Redacted } from "effect";
import { EvlogLogger } from "iii-effect";

import { addressOf, askFirst, askHost, kept } from "./ask-host.ts";
import { compared, feedFields, listedNow, showId } from "./episode-row.ts";
import type { Changes, Writing } from "./episode-row.ts";
import {
  knownEpisodes,
  outname,
  trimEpisodes,
  unlist,
  writeEpisodes,
} from "./episode-store.ts";
import { FeedRefused, NoSuchFeed } from "./errors.ts";
import { feedAt, feedById, feedClaimed, updateFeed } from "./feed-store.ts";
import type { Claim, FeedRow } from "./feed-store.ts";
import type { Address } from "./fetch-feed.ts";
import { alikesOf, knownMarks, markFor } from "./marks.ts";
import type { Mark } from "./marks.ts";
import { readFrom } from "./move.ts";
import { announcedMove, keepWhileThere, mayMove, placeOf } from "./place.ts";
import type { Announced } from "./place.ts";
import type { ReadFeed } from "./read-feed.ts";
import { settings } from "./settings.ts";
import { together } from "./tables.ts";

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** How a feed is written: a private one without its addresses, and known by keyed marks. */
export const writingFor = (feedId: string, isPrivate: boolean) =>
  Effect.gen(function* choosingMarks() {
    // The key of the marks before the marks: the first private feed makes it.
    const mark = yield* markFor(isPrivate);
    const marks = yield* knownMarks;
    const writing: Writing = {
      feedId,
      former: isPrivate ? [] : marks.slice(1),
      isPrivate,
      mark,
    };
    return { marks, writing };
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
const UNCHANGED: Changes = { added: [], changed: [], gone: [], outnamed: [] };

/**
 * How this feed doubles a followed one, looked for where it is written, since several are read at once:
 * one read from an address of this one's, or, when this one was never read, one that is the same show
 * by all both say and that the person did not say to keep beside it.
 */
const doubled = (row: FeedRow, addresses: readonly string[], claim: Claim) =>
  Effect.gen(function* lookingFor() {
    const there = yield* feedAt(addresses, row.id);
    if (there?.followed === 1) {
      return "same_address" as const;
    }
    const alike =
      row.checked_ms === null && row.apart === 0
        ? yield* feedClaimed(claim, row.id)
        : undefined;
    return alike === undefined ? undefined : ("same_show" as const);
  });

/**
 * Asks a kept feed's host. One called free in an imported list was never asked before, so where its
 * host leads is judged now, and it is private from now on when that is an address with a key.
 */
const askKept = (row: FeedRow, address: Redacted.Redacted<Address>) =>
  Effect.gen(function* askingKept() {
    if (row.private === 1 || row.checked_ms !== null || row.apart === 1) {
      const answer = yield* askHost(address, row.private === 1, {
        etag: row.etag ?? undefined,
        lastModified: row.last_modified ?? undefined,
      });
      return { answer, row };
    }
    const { answer, isPrivate } = yield* askFirst(address, false);
    const { alike } = yield* feedById(row.id);
    // Moved meanwhile, it is left to its next read, as below.
    if (!isPrivate || alike !== row.alike) {
      return { answer, row };
    }
    const through = Option.isSome(answer) ? answer.value.asked : [];
    const from = Redacted.value(address);
    return { answer, row: yield* readFrom(row, from, true, { through }) };
  });

/** Reads one feed and keeps what changed. Its failure is recorded by `refreshed`. */
const readKept = (asKept: FeedRow) =>
  Effect.gen(function* reading() {
    const { new_within_days, refresh_minutes } = yield* settings.get;
    const address = yield* addressOf(asKept);
    const from = Redacted.value(address);
    const { answer, row } = yield* askKept(asKept, address);
    const isPrivate = row.private === 1;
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
    const { feed, movedTo, text, validators } = answer.value;
    const { marks, writing } = yield* writingFor(row.id, isPrivate);
    // Of a private feed's text too, only a keyed mark: the listener's own address is mostly in it.
    const digest = writing.mark(text);
    const announced: Announced =
      movedTo === undefined
        ? yield* announcedMove(row, feed)
        : { kind: "moved", to: movedTo };
    const to = mayMove(
      row,
      from,
      announced.kind === "moved" ? announced.to : undefined
    );
    const addresses = alikesOf(
      marks,
      announced.kind === "moved" ? [from.url, announced.to] : [from.url]
    );
    const place =
      to === undefined ? {} : placeOf(row.id, to, isPrivate, writing.mark);
    // Asked in full again until the move it announces is proven, however long its text stays.
    const waiting = announced.kind === "unproven";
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
        // One of the two is enough, or each episode would be reported twice. One that nobody follows
        // reports nothing, so it is read beside the other.
        const claim = claimOf(writing, marks, feed);
        const problem =
          row.followed === 1
            ? yield* doubled(row, addresses, claim)
            : undefined;
        if (problem !== undefined) {
          yield* updateFeed(row.id, {
            followed: 0,
            problem,
            problem_ms: nowMs,
          });
          return;
        }
        const found = unchanged
          ? UNCHANGED
          : compared(now, yield* knownEpisodes(row.id));
        yield* outname(found.outnamed);
        yield* writeEpisodes([...found.added, ...found.changed]);
        yield* unlist(found.gone);
        yield* trimEpisodes(row.id);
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

/** A feed asked again within this is not asked: a person pressing twice, an agent in a loop. */
const JUST_READ_MS = 60_000;

/** Reads one feed, unless it was read just now or its host asked to be left alone for longer. */
export const refreshedOnce = (row: FeedRow) =>
  Effect.gen(function* refreshingOnce() {
    const nowMs = yield* Clock.currentTimeMillis;
    const leftAlone =
      row.problem === "busy"
        ? nowMs < row.next_ms
        : row.problem === null && nowMs - (row.checked_ms ?? 0) < JUST_READ_MS;
    return leftAlone ? NOTHING : yield* refreshed(row);
  });
