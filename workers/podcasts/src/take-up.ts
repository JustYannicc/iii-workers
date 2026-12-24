// Taking up a feed: whether its address holds a key, whether the show is followed already, and
// writing it with the episodes it has, none of them new.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Option, Redacted } from "effect";
import type { Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import {
  dropAddress,
  keepAddress,
  looksOpen,
  ownName,
  readAddress,
  siteOf,
} from "./addresses.ts";
import { feedOf } from "./answers.ts";
import { askHost, kept } from "./ask-host.ts";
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
import { alikesOf, knownMarks, markFor } from "./marks.ts";
import type { Mark } from "./marks.ts";
import { announcesMove, keepWhileThere, placeOf } from "./place.ts";
import { claimOf, writingOf } from "./read.ts";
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
 * Whether an address is kept as the person's own: always with a sign-in, and otherwise unless it
 * was said to be public or nothing in it could be a key.
 */
export const isOwn = ({ url, username }: Address, open: boolean | undefined) =>
  username !== undefined || !(open === true || looksOpen(new URL(url)));

export const alreadyFollowed = ({ id, title }: FeedRow) =>
  new AlreadyFollowed({ feed_id: id, title });

/** A feed as it starts out, before anything was read of it. */
export const unread = (
  title: string,
  address: Address,
  isPrivate: boolean,
  mark: Mark,
  nowMs: number
): FeedRow => {
  // Its own, never made of its address.
  const id = randomUUID();
  return {
    ...placeOf(id, address, isPrivate, mark),
    added_ms: nowMs,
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
  };
};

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
export const afresh = Clock.currentTimeMillis.pipe(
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

/** Follows a feed again: what came out meanwhile is recorded, not reported. */
export const takeUpAgain = (id: string) =>
  Effect.gen(function* again() {
    yield* updateFeed(id, {
      ...(yield* afresh),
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
    yield* updateFeed(row.id, place);
    // Kept under a name of the person's from now on: this worker's copy of the one before goes.
    if (own && secret !== undefined && row.secret === ownName(row.id)) {
      yield* dropAddress(row.secret);
    }
    return { ...row, ...place };
  });

/** Reads a feed for the first time and keeps it with the episodes it has. */
export const takeUp = (
  address: Redacted.Redacted<Address>,
  isPrivate: boolean,
  secret?: string
) =>
  Effect.gen(function* takingUp() {
    const plain = Redacted.value(address);
    // The key of the marks before the marks: the first private feed makes it.
    const mark = yield* markFor(isPrivate);
    const marks = yield* knownMarks;
    const before = yield* feedAt(alikesOf(marks, [plain.url]));
    if (before?.followed === 1) {
      return yield* alreadyFollowed(before);
    }
    const answer = yield* askHost(address);
    if (Option.isNone(answer)) {
      // Nothing was sent to compare with, so a host saying "unchanged" answered something else.
      return yield* new FeedRefused({
        host: siteOf(plain.url),
        reason: "not_a_feed",
      });
    }
    const { digest, feed, movedTo, validators } = answer.value;
    const nowMs = yield* Clock.currentTimeMillis;
    const { refresh_minutes } = yield* settings.get;
    const start = unread(feed.title, plain, isPrivate, mark, nowMs);
    const { id } = start;
    const writing = writingOf(id, isPrivate, address, mark);
    const alikes = alikesOf(
      marks,
      movedTo === undefined ? [plain.url] : [plain.url, movedTo]
    );
    const sameShow = Effect.gen(function* lookingFor() {
      return (
        (yield* feedAt(alikes)) ??
        (yield* feedClaimed(claimOf(writing, marks, feed)))
      );
    });
    const same = yield* sameShow;
    if (same?.followed === 0) {
      yield* readFrom(same, plain, isPrivate, secret).pipe(
        // Removed at this very moment: following it once more starts it anew.
        Effect.catchTag("NoSuchFeed", () =>
          Effect.fail(new FeedRefused({ reason: "not_kept" }))
        )
      );
      return yield* takeUpAgain(same.id);
    }
    // Read in full again while it says it lives elsewhere, until that is proven.
    const waiting = announcesMove(start, feed);
    const row: FeedRow = {
      ...start,
      ...feedFields(writing, feed),
      ...kept(isPrivate, waiting ? {} : validators),
      checked_ms: nowMs,
      digest: waiting ? null : digest,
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
          // Asked again where it is written, so two calls at once follow one feed.
          const other = yield* sameShow;
          if (other !== undefined) {
            return yield* alreadyFollowed(other);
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
