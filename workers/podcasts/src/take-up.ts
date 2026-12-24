// Taking up a feed: whether its address holds a key, whether the show is followed already, and
// writing it with the episodes it has, none of them new.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Option, Redacted } from "effect";
import type { Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import {
  dropAddress,
  keepAddress,
  ownName,
  privacyOf,
  readAddress,
} from "./addresses.ts";
import { feedOf } from "./answers.ts";
import { episodeRow, feedFields } from "./episode-row.ts";
import { writeEpisodes } from "./episode-store.ts";
import { AlreadyFollowed, FeedRefused } from "./errors.ts";
import { feedById, feedLike, insertFeed, updateFeed } from "./feed-store.ts";
import type { FeedRow } from "./feed-store.ts";
import type { Address } from "./fetch-feed.ts";
import { alikeOf, alikesOf, knownMarks, markFor } from "./marks.ts";
import type { Mark } from "./marks.ts";
import { askHost, writingOf } from "./read.ts";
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

export const privacy = (address: Address) =>
  address.username === undefined ? privacyOf(new URL(address.url)) : "private";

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
    added_ms: nowMs,
    address: isPrivate ? null : address.url,
    alike: alikeOf(mark, address.url),
    author: null,
    checked_ms: null,
    description: "",
    digest: null,
    etag: null,
    failures: 0,
    followed: 1,
    host: new URL(address.url).hostname,
    id,
    image: null,
    language: null,
    last_modified: null,
    medium: "podcast",
    next_ms: nowMs,
    podcast_guid: null,
    private: isPrivate ? 1 : 0,
    problem: null,
    problem_ms: null,
    secret: isPrivate ? ownName(id) : null,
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

/** Follows a feed again as if never read: what came out meanwhile is recorded, not reported. */
export const takeUpAgain = (id: string) =>
  Effect.gen(function* again() {
    yield* updateFeed(id, {
      checked_ms: null,
      digest: null,
      etag: null,
      followed: 1,
      last_modified: null,
      next_ms: yield* Clock.currentTimeMillis,
    });
    return yield* answered(id).pipe(Effect.catchTag("NoSuchFeed", Effect.die));
  });

/** Reads a feed for the first time and keeps it with the episodes it has. */
export const takeUp = (
  address: Redacted.Redacted<Address>,
  isPrivate: boolean,
  secret?: string
) =>
  Effect.gen(function* takingUp() {
    const { url } = Redacted.value(address);
    const marks = yield* knownMarks;
    const before = yield* feedLike(
      isPrivate,
      undefined,
      alikesOf(marks, [url])
    );
    if (before?.followed === 0) {
      return yield* takeUpAgain(before.id);
    }
    if (before !== undefined) {
      return yield* alreadyFollowed(before);
    }
    const answer = yield* askHost(address);
    if (Option.isNone(answer)) {
      // Nothing was sent to compare with, so a host saying "unchanged" answered something else.
      return yield* new FeedRefused({
        host: new URL(url).hostname,
        reason: "not_a_feed",
      });
    }
    const { digest, feed, movedTo, validators } = answer.value;
    const alikes = alikesOf(
      marks,
      [url, movedTo, isPrivate ? undefined : feed.self].filter(
        (each) => each !== undefined
      )
    );
    const nowMs = yield* Clock.currentTimeMillis;
    const { refresh_minutes } = yield* settings.get;
    const mark = yield* markFor(isPrivate);
    const start = unread(
      feed.title,
      Redacted.value(address),
      isPrivate,
      mark,
      nowMs
    );
    const { id } = start;
    const writing = writingOf(id, isPrivate, address, mark);
    const row: FeedRow = {
      ...start,
      ...feedFields(writing, feed),
      secret: secret ?? start.secret,
      checked_ms: nowMs,
      digest,
      etag: validators.etag ?? null,
      last_modified: validators.lastModified ?? null,
      next_ms: nowMs + refresh_minutes * MINUTE_MS,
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
          const same = yield* feedLike(
            isPrivate,
            row.podcast_guid ?? undefined,
            alikes
          );
          if (same !== undefined) {
            return yield* alreadyFollowed(same);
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
