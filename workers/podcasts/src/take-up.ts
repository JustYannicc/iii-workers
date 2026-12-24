// Taking up a feed: whether its address holds a key, whether the show is followed already, and
// writing it with the episodes it has, none of them new.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Option, Redacted } from "effect";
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
import { askHost, kept } from "./ask-host.ts";
import { episodeRow, feedFields } from "./episode-row.ts";
import { hideEpisodes, writeEpisodes } from "./episode-store.ts";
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
import { keysOf } from "./keys.ts";
import { alikesOf, digestOf, markFor } from "./marks.ts";
import type { Mark } from "./marks.ts";
import { announcesMove, keepWhileThere, placeOf } from "./place.ts";
import { claimOf, writingFor } from "./read.ts";
import { settings } from "./settings.ts";
import { together } from "./tables.ts";
import { hidden } from "./text.ts";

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

/** As if never read from where it is read now. */
const afresh = Clock.currentTimeMillis.pipe(
  Effect.map((nowMs) => ({
    digest: null,
    etag: null,
    failures: 0,
    last_modified: null,
    next_ms: nowMs,
    problem: null,
    problem_ms: null,
  }))
);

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

/**
 * Reads a feed from another address from now on, which was read already. One that was private stays
 * so: what is kept of it was kept as such.
 */
export const readFrom = (
  row: FeedRow,
  address: Address,
  isPrivate: boolean,
  secret?: string
) =>
  Effect.gen(function* moving() {
    const own = row.private === 1 || isPrivate;
    const place = {
      ...placeOf(row.id, address, own, yield* markFor(own), secret),
      ...(yield* afresh),
    };
    if (own && secret === undefined) {
      yield* keepWhileThere(row.id, address);
    }
    yield* together(
      Effect.gen(function* writingPlace() {
        yield* updateFeed(row.id, place);
        if (own && row.private === 0) {
          // Its key may be the one it was public with, and stand in anything kept since.
          const keys = keysOf([address, { url: row.address ?? address.url }]);
          yield* hideEpisodes(row.id, (text) => hidden(text, keys));
          yield* updateFeed(row.id, {
            author: row.author === null ? null : hidden(row.author, keys),
            description: hidden(row.description, keys),
            image: null,
            podcast_guid: null,
            title: hidden(row.title, keys),
            website: null,
          });
        }
      })
    );
    // Kept under a name of the person's from now on: this worker's copy of the one before goes.
    if (own && secret !== undefined && row.secret === ownName(row.id)) {
      yield* dropAddress(row.secret);
    }
    return { ...row, ...place };
  });

/** Makes a private feed a public one, read anew from its address, which is no secret any more. */
export const openUp = (row: FeedRow, address: Address) =>
  Effect.gen(function* opening() {
    const place = {
      ...placeOf(row.id, address, false, digestOf),
      ...(yield* afresh),
      podcast_guid: null,
    };
    yield* updateFeed(row.id, place);
    yield* dropAddress(ownName(row.id));
    return { ...row, ...place };
  });

/** Reads a feed for the first time and keeps it with the episodes it has. */
export const takeUp = (
  address: Redacted.Redacted<Address>,
  {
    anyway = false,
    isPrivate,
    secret,
  }: {
    readonly anyway?: boolean | undefined;
    readonly isPrivate: boolean;
    readonly secret?: string;
  }
) =>
  Effect.gen(function* takingUp() {
    const plain = Redacted.value(address);
    // Its own id, made before anything is known of it.
    const id = randomUUID();
    const { marks, writing } = yield* writingFor(id, isPrivate);
    const before = yield* feedAt(alikesOf(marks, [plain.url]));
    if (before?.followed === 1) {
      return yield* alreadyFollowed(before, true);
    }
    const answer = yield* askHost(address, isPrivate);
    if (Option.isNone(answer)) {
      // Nothing was sent to compare with, so a host saying "unchanged" answered something else.
      return yield* new FeedRefused({
        host: siteOf(plain.url),
        reason: "not_a_feed",
      });
    }
    const { feed, movedTo, text, validators } = answer.value;
    // Where its host sends whoever asks here for good is the same address as this.
    const addresses = alikesOf(
      marks,
      movedTo === undefined ? [plain.url] : [plain.url, movedTo]
    );
    const there = yield* feedAt(addresses);
    if (there?.followed === 0) {
      yield* readFrom(there, plain, isPrivate, secret).pipe(
        // Removed at this very moment: following it once more starts it anew.
        Effect.catchTag("NoSuchFeed", () =>
          Effect.fail(new FeedRefused({ reason: "not_kept" }))
        )
      );
      return yield* takeUpAgain(there.id);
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
            return yield* alreadyFollowed(same, true);
          }
          const alike = anyway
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
