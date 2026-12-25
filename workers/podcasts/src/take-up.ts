// Taking up a feed: whether its address holds a key, whether the show is followed already, and
// writing it with the episodes it has, none of them new.
import { randomUUID } from "node:crypto";

import { Clock, Data, Effect, Option, Redacted } from "effect";
import type { Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import {
  dropAddress,
  holdsKey,
  keepAddress,
  ownName,
  readAddress,
  siteOf,
} from "./addresses.ts";
import { feedOf } from "./answers.ts";
import { askFirst, kept } from "./ask-host.ts";
import { episodeRow, feedFields } from "./episode-row.ts";
import { writeEpisodes } from "./episode-store.ts";
import { AlreadyFollowed, FeedRefused } from "./errors.ts";
import {
  feedAt,
  feedById,
  feedClaimed,
  insertFeed,
  updateFeed,
} from "./feed-store.ts";
import type { FeedRow } from "./feed-store.ts";
import type { Address } from "./fetch-feed.ts";
import { alikesOf, knownMarks } from "./marks.ts";
import type { Mark } from "./marks.ts";
import { afresh, readFrom } from "./move.ts";
import { announcesMove, placeOf } from "./place.ts";
import type { ReadFeed } from "./read-feed.ts";
import { claimOf, refreshed, refreshedOnce, writingFor } from "./read.ts";
import { settings } from "./settings.ts";
import { together } from "./tables.ts";

const MINUTE_MS = 60_000;

/** What a call says of itself on its wide event. */
export const note = (fields: Schema.JsonObject) =>
  Effect.gen(function* noting() {
    (yield* EvlogLogger).set({ podcasts: fields });
  });

export const answered = (id: string) => Effect.map(feedById(id), feedOf);

export const usable = (
  text: string,
  signIn?: Parameters<typeof readAddress>[1]
) =>
  Option.match(readAddress(text, signIn), {
    onNone: () => Effect.fail(new FeedRefused({ reason: "address_unusable" })),
    onSome: Effect.succeed,
  });

/**
 * Whether a feed is private: until somebody says it is not, and whatever they say with a sign-in or
 * an address that plainly holds a key.
 */
export const isPrivateFeed = (
  { url, username }: Address,
  open: boolean | undefined
) => open !== true || username !== undefined || holdsKey(new URL(url));

export const alreadyFollowed = (
  { id, title }: FeedRow,
  same_address: boolean
) => new AlreadyFollowed({ feed_id: id, same_address, title });

/** A feed as it starts out, before anything was read of it. */
export const unread = (
  id: string,
  title: string,
  address: Address,
  isPrivate: boolean,
  mark: Mark,
  nowMs: number
): FeedRow => ({
  ...placeOf(id, address, isPrivate, mark),
  added_ms: nowMs,
  apart: 0,
  author: null,
  checked_ms: null,
  description: "",
  digest: null,
  etag: null,
  failures: 0,
  followed: 1,
  id,
  image: null,
  language: null,
  last_modified: null,
  medium: "podcast",
  next_ms: nowMs,
  podcast_guid: null,
  problem: null,
  problem_ms: null,
  title,
  website: null,
});

/** Keeps a private feed's address, and forgets it again when the feed could not be kept. */
export const withAddress = <A, E, R>(
  row: FeedRow,
  address: Redacted.Redacted<Address>,
  effect: Effect.Effect<A, E, R>
) =>
  row.secret === ownName(row.id)
    ? Effect.andThen(
        keepAddress(row.id, address),
        Effect.tapError(effect, () =>
          Effect.ignore(dropAddress(ownName(row.id)))
        )
      )
    : effect;

/**
 * Follows a feed again, as the person said: also beside one that looks like the same show. What
 * came out meanwhile is recorded, not reported.
 */
export const takeUpAgain = (id: string) =>
  Effect.gen(function* again() {
    yield* updateFeed(id, {
      ...(yield* afresh),
      apart: 1,
      checked_ms: null,
      followed: 1,
    });
    return yield* answered(id).pipe(Effect.catchTag("NoSuchFeed", Effect.die));
  });

/** What came of a feed that is kept and not followed. What goes wrong is on the feed. */
const looked = (row: FeedRow, reading: typeof refreshed) =>
  Effect.gen(function* looking() {
    yield* note({ feed: row.id });
    yield* Effect.result(reading(row));
    return yield* answered(row.id).pipe(
      Effect.catchTag("NoSuchFeed", Effect.die)
    );
  });

/** Kept by another call while this one read the feed. */
class KeptMeanwhile extends Data.TaggedError("KeptMeanwhile") {}

interface TakingUp {
  readonly anyway?: boolean | undefined;
  readonly isPrivate: boolean;
  readonly once?: boolean | undefined;
  readonly secret?: string;
}

/** Whether a call says more of a kept feed than is known: that it is private, or its secret. */
const saysMore = (row: FeedRow, { isPrivate, secret }: TakingUp) =>
  (secret !== undefined && secret !== row.secret) ||
  (isPrivate && row.private === 0);

/** What was found at an address that a kept feed, which nobody follows, is read from. */
interface Found {
  readonly feed: ReadFeed;
  readonly isPrivate: boolean;
  readonly plain: Address;
  readonly through: readonly string[];
}

/** Follows a feed that is kept, or with `once` only reads it, from where it was found now. */
const takeKept = (
  there: FeedRow,
  asking: TakingUp,
  { feed, isPrivate, plain, through }: Found
) =>
  Effect.gen(function* takingKept() {
    const { anyway, once, secret } = asking;
    if (once === true && !saysMore(there, { ...asking, isPrivate })) {
      return yield* looked(there, refreshedOnce);
    }
    const readHere = readFrom(there, plain, isPrivate, {
      secret,
      through,
    }).pipe(
      Effect.andThen(feedById(there.id)),
      // Removed at this very moment: following it once more starts it anew.
      Effect.catchTag("NoSuchFeed", () =>
        Effect.fail(new FeedRefused({ reason: "not_kept" }))
      )
    );
    if (once === true) {
      return yield* looked(yield* readHere, refreshed);
    }
    // Private after all, it is hidden whatever is answered then. Else a refusal leaves it as it was.
    const hides = isPrivate && there.private === 0;
    if (hides) {
      yield* readHere;
    }
    // It may never have been followed, so it is asked of it too whether it doubles a show.
    if (anyway !== true && there.apart === 0) {
      const { marks, writing } = yield* writingFor(
        there.id,
        isPrivate || there.private === 1
      );
      const alike = yield* feedClaimed(claimOf(writing, marks, feed), there.id);
      if (alike !== undefined) {
        return yield* alreadyFollowed(alike, false);
      }
    }
    if (!hides) {
      yield* readHere;
    }
    return yield* takeUpAgain(there.id);
  });

const attempt = (address: Redacted.Redacted<Address>, asking: TakingUp) =>
  Effect.gen(function* takingUp() {
    const {
      anyway = false,
      isPrivate: asPrivate,
      once = false,
      secret,
    } = asking;
    const plain = Redacted.value(address);
    // Its own id, made before anything is known of it.
    const id = randomUUID();
    const before = yield* feedAt(alikesOf(yield* knownMarks, [plain.url]));
    if (before?.followed === 1) {
      return yield* alreadyFollowed(before, true);
    }
    if (once && before !== undefined && !saysMore(before, asking)) {
      return yield* looked(before, refreshedOnce);
    }
    const { answer, isPrivate } = yield* askFirst(address, asPrivate);
    if (Option.isNone(answer)) {
      // Nothing was sent to compare with, so a host saying "unchanged" answered something else.
      return yield* new FeedRefused({
        host: siteOf(plain.url),
        reason: "not_a_feed",
      });
    }
    const { asked, feed, movedTo, text, validators } = answer.value;
    const { marks, writing } = yield* writingFor(id, isPrivate);
    // Where its host sends whoever asks here for good is the same address as this.
    const addresses = alikesOf(
      marks,
      movedTo === undefined ? [plain.url] : [plain.url, movedTo]
    );
    const there = yield* feedAt(addresses);
    if (there?.followed === 0) {
      const found = { feed, isPrivate, plain, through: asked };
      return yield* takeKept(there, asking, found);
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const { refresh_minutes } = yield* settings.get;
    const start = unread(id, feed.title, plain, isPrivate, writing.mark, nowMs);
    // Read in full again while it says it lives elsewhere, until that is proven.
    const waiting = announcesMove(start, feed);
    const row: FeedRow = {
      ...start,
      ...feedFields(writing, feed),
      ...kept(isPrivate, waiting ? {} : validators),
      apart: anyway ? 1 : 0,
      checked_ms: nowMs,
      digest: waiting ? null : writing.mark(text),
      followed: once ? 0 : 1,
      next_ms: nowMs + refresh_minutes * MINUTE_MS,
      secret: secret ?? start.secret,
    };
    const episodes = feed.episodes
      .map((episode) => episodeRow(writing, episode, { fresh: false, nowMs }))
      .toReversed();
    yield* withAddress(
      row,
      address,
      together(
        Effect.gen(function* writingFeed() {
          // Asked where it is written, so two calls at once follow one feed.
          const same = yield* feedAt(addresses);
          if (same !== undefined) {
            return yield* same.followed === 1
              ? alreadyFollowed(same, true)
              : new KeptMeanwhile();
          }
          // Only looked at, it stands beside a show it may be without doubling it.
          const alike =
            anyway || once
              ? undefined
              : yield* feedClaimed(claimOf(writing, marks, feed));
          if (alike !== undefined) {
            return yield* alreadyFollowed(alike, false);
          }
          yield* insertFeed(row);
          return yield* writeEpisodes(episodes);
        })
      )
    );
    yield* note({
      episodes: episodes.length,
      feed: id,
      private: isPrivate,
      skipped: feed.skipped,
    });
    // Written a moment ago: its absence is a broken database.
    return yield* answered(id).pipe(Effect.catchTag("NoSuchFeed", Effect.die));
  });

/**
 * Reads a feed for the first time and keeps it with the episodes it has: followed, or with `once`
 * only looked at, as an unfollowed one is kept. One kept by another call meanwhile is taken as it
 * then is.
 */
export const takeUp = (address: Redacted.Redacted<Address>, asking: TakingUp) =>
  attempt(address, asking).pipe(
    Effect.retry({
      times: 2,
      while: (failure) => failure._tag === "KeptMeanwhile",
    }),
    Effect.catchTag("KeptMeanwhile", () =>
      Effect.fail(new FeedRefused({ reason: "not_kept" }))
    )
  );
