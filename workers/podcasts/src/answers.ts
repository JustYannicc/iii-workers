// The kept rows as this worker answers them.
import { Option, Schema } from "effect";
import type { Types } from "effect";

import { Linked, Medium } from "./episode-shapes.ts";
import type { Episode } from "./episode-shapes.ts";
import type { EpisodeRow } from "./episode-store.ts";
import { FeedProblem, wordsOf } from "./errors.ts";
import type { CountedFeed } from "./feed-store.ts";
import type { EpisodeCard, Feed } from "./shapes.ts";

export const iso = (ms: number) => new Date(ms).toISOString();

const isProblem = Schema.is(FeedProblem);

type Answer<A> = Types.Mutable<A>;

export const feedOf = (row: CountedFeed): Feed => {
  const feed: Answer<Feed> = {
    added_at: iso(row.added_ms),
    description: row.description,
    episodes: row.episodes,
    followed: row.followed === 1,
    host: row.host,
    id: row.id,
    medium: row.medium,
    private: row.private === 1,
    title: row.title,
  };
  for (const field of [
    "address",
    "author",
    "image",
    "language",
    "website",
  ] as const) {
    const value = row[field];
    if (value !== null) {
      feed[field] = value;
    }
  }
  // A private feed's is only a mark of it.
  if (row.podcast_guid !== null && row.private === 0) {
    feed.podcast_guid = row.podcast_guid;
  }
  if (row.checked_ms !== null) {
    feed.checked_at = iso(row.checked_ms);
  }
  if (row.latest_ms !== null) {
    feed.latest_at = iso(row.latest_ms);
  }
  if (isProblem(row.problem)) {
    feed.problem = {
      message: `${row.host}: ${wordsOf(row.problem)}.`,
      reason: row.problem,
      since: iso(row.problem_ms ?? row.added_ms),
    };
  }
  return feed;
};

export const cardOf = (row: EpisodeRow): EpisodeCard => {
  const card: Answer<EpisodeCard> = {
    feed_id: row.feed_id,
    id: row.id,
    private: row.private === 1,
    show: row.show,
    title: row.title,
  };
  for (const field of ["duration_seconds", "number", "season"] as const) {
    const value = row[field];
    if (value !== null) {
      card[field] = value;
    }
  }
  for (const field of ["image", "type", "website"] as const) {
    const value = row[field];
    if (value !== null) {
      card[field] = value;
    }
  }
  if (row.published_ms !== null) {
    card.published_at = iso(row.published_ms);
  }
  return card;
};

const mediaOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Medium))
);
const linkedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Linked));
const allLinked = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Linked))
);

export const episodeOf = (row: EpisodeRow): Episode => {
  const episode: Answer<Episode> = {
    ...cardOf(row),
    listed: row.listed === 1,
    media: Option.getOrElse(mediaOf(row.media), () => []),
    summary: row.summary,
    transcripts: Option.getOrElse(allLinked(row.transcripts), () => []),
  };
  const chapters = linkedOf(row.chapters);
  if (Option.isSome(chapters)) {
    episode.chapters = chapters.value;
  }
  return episode;
};
