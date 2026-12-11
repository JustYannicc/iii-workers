/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Two kinds of shape: what Helix answers (decoded with only the fields used), and what this
// worker's own functions return; at the end, a stream and a video as the watching layer's Item.
import { Schema } from "effect";
import type { Types } from "effect";
import type { Item } from "watching/backend";

/** An optional field with its description. */
export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** A Twitch user, channel or video id: digits. Anything else could leave the query. */
export const TwitchId = Schema.String.check(
  Schema.isPattern(/^[0-9]{1,20}$/u)
).annotate({ description: "A Twitch id, digits only, such as 100000001." });

/** A Twitch login, as in twitch.tv/<login>: what a person reads a channel or a user by. */
export const Login = Schema.String.check(
  Schema.isPattern(/^[a-z0-9_]{1,25}$/u)
).annotate({
  description:
    "A Twitch login, as in twitch.tv/<login>: lowercase letters, digits and underscores, such as somechannel.",
});

/** The cursor a page is asked after, and the one it answers with. */
export const cursor = optional(
  Schema.String,
  "next_cursor from the previous page."
);
export const NextCursor = Schema.NullOr(Schema.String).annotate({
  description: "Pass back as cursor for the next page; null on the last page.",
});

/** How many to return, between 1 and `most`. */
export const first = (most: number, otherwise: number) =>
  optional(
    Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })),
    `Most to return, ${otherwise} unless given.`
  );

// Helix's answers.

const Pagination = Schema.Struct({
  cursor: Schema.optionalKey(Schema.String),
});

/** A Helix list: data, while there is more a cursor, and for some lists how many in all. */
export const Page = <S extends Schema.Top>(item: S) =>
  Schema.Struct({
    data: Schema.Array(item),
    pagination: Schema.optionalKey(Pagination),
    total: Schema.optionalKey(Schema.Int),
  });

export const FollowedAnswer = Schema.Struct({
  broadcaster_id: Schema.String,
  broadcaster_login: Schema.String,
  broadcaster_name: Schema.String,
  followed_at: Schema.String,
});
export type FollowedAnswer = typeof FollowedAnswer.Type;

export const StreamAnswer = Schema.Struct({
  game_name: Schema.String,
  id: Schema.String,
  started_at: Schema.String,
  thumbnail_url: Schema.String,
  title: Schema.String,
  user_id: Schema.String,
  user_login: Schema.String,
  user_name: Schema.String,
  viewer_count: Schema.Int,
});
export type StreamAnswer = typeof StreamAnswer.Type;

export const VideoAnswer = Schema.Struct({
  created_at: Schema.String,
  duration: Schema.String,
  id: Schema.String,
  published_at: Schema.NullOr(Schema.String),
  stream_id: Schema.NullOr(Schema.String),
  thumbnail_url: Schema.String,
  title: Schema.String,
  type: Schema.String,
  url: Schema.String,
  user_id: Schema.String,
  user_login: Schema.String,
  user_name: Schema.String,
  view_count: Schema.Int,
});
export type VideoAnswer = typeof VideoAnswer.Type;

export const ChannelAnswer = Schema.Struct({
  broadcaster_login: Schema.String,
  display_name: Schema.String,
  game_name: Schema.String,
  id: Schema.String,
  is_live: Schema.Boolean,
  started_at: Schema.String,
  thumbnail_url: Schema.String,
  title: Schema.String,
});

export const UserSubscriptionAnswer = Schema.Struct({
  is_gift: Schema.Boolean,
  tier: Schema.String,
});

// What this worker's functions return.

export const Channel = Schema.Struct({
  id: Schema.String,
  login: Schema.String.annotate({
    description: "The name in the channel's address, twitch.tv/<login>.",
  }),
  name: Schema.String.annotate({ description: "The name Twitch shows." }),
});

export const Stream = Schema.Struct({
  category: Schema.String.annotate({
    description: "The game or category streamed; empty when none is set.",
  }),
  channel: Channel,
  id: Schema.String.annotate({
    description:
      "The broadcast's id; its VOD carries it as stream_id once Twitch keeps one.",
  }),
  started_at: Schema.String,
  thumbnail: Schema.String,
  title: Schema.String,
  url: Schema.String,
  viewers: Schema.Int,
});
export type Stream = typeof Stream.Type;

export const VideoType = Schema.Literals(["archive", "highlight", "upload"]);
export type VideoType = typeof VideoType.Type;

export const Video = Schema.Struct({
  channel: Channel,
  duration_seconds: Schema.Int,
  id: Schema.String,
  published_at: Schema.String,
  stream_id: Schema.NullOr(Schema.String),
  thumbnail: Schema.String,
  title: Schema.String,
  type: Schema.String.annotate({
    description:
      "archive (a past broadcast), highlight, upload, or another kind Twitch adds.",
  }),
  url: Schema.String,
  views: Schema.Int,
});
export type Video = typeof Video.Type;

export const SearchedChannel = Schema.Struct({
  category: Schema.String,
  channel: Channel,
  live: Schema.Boolean,
  started_at: Schema.NullOr(Schema.String),
  thumbnail: Schema.String,
  title: Schema.String,
  url: Schema.String,
});

// From one to the other.

const PLAYS_IN = "Twitch, on twitch.tv or its app";

const channelUrl = (login: string) =>
  `https://www.twitch.tv/${encodeURIComponent(login)}`;

/** "1h2m3s" as seconds; 0 for what is not that. */
export const durationSeconds = (duration: string) => {
  const match =
    /^(?:(?<hours>\d+)h)?(?:(?<minutes>\d+)m)?(?:(?<seconds>\d+)s)?$/u.exec(
      duration
    );
  if (match === null) {
    return 0;
  }
  const { hours = "0", minutes = "0", seconds = "0" } = match.groups ?? {};
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
};

export const toStream = (answer: StreamAnswer): Stream => ({
  category: answer.game_name,
  channel: {
    id: answer.user_id,
    login: answer.user_login,
    name: answer.user_name,
  },
  id: answer.id,
  started_at: answer.started_at,
  thumbnail: answer.thumbnail_url.replace("{width}x{height}", "640x360"),
  title: answer.title,
  url: channelUrl(answer.user_login),
  viewers: answer.viewer_count,
});

export const toVideo = (answer: VideoAnswer): Video => ({
  channel: {
    id: answer.user_id,
    login: answer.user_login,
    name: answer.user_name,
  },
  duration_seconds: durationSeconds(answer.duration),
  id: answer.id,
  published_at: answer.published_at ?? answer.created_at,
  stream_id: answer.stream_id,
  // Twitch serves VOD thumbnails at 320x180 only.
  thumbnail: answer.thumbnail_url.replace("%{width}x%{height}", "320x180"),
  title: answer.title,
  type: answer.type,
  url: answer.url,
  views: answer.view_count,
});

export const toSearched = (answer: typeof ChannelAnswer.Type) => ({
  category: answer.game_name,
  channel: {
    id: answer.id,
    login: answer.broadcaster_login,
    name: answer.display_name,
  },
  live: answer.is_live,
  started_at: answer.started_at === "" ? null : answer.started_at,
  thumbnail: answer.thumbnail_url,
  title: answer.title,
  url: channelUrl(answer.broadcaster_login),
});

/** A live broadcast as the watching layer's item. */
export const streamItem = (stream: Stream): Item => ({
  channel: { id: stream.channel.id, name: stream.channel.name },
  id: stream.id,
  kind: "stream",
  live: true,
  plays_in: PLAYS_IN,
  published_at: stream.started_at,
  service: "twitch",
  thumbnail: stream.thumbnail,
  title: stream.title === "" ? `${stream.channel.name} is live` : stream.title,
  url: stream.url,
});

/** A VOD, highlight or upload as the watching layer's item. */
export const videoItem = (video: Video): Item => {
  const item: Types.Mutable<Item> = {
    channel: { id: video.channel.id, name: video.channel.name },
    id: video.id,
    kind: "video",
    plays_in: PLAYS_IN,
    published_at: video.published_at,
    service: "twitch",
    title: video.title,
    url: video.url,
  };
  if (video.duration_seconds > 0) {
    item.duration_seconds = video.duration_seconds;
  }
  if (video.thumbnail !== "") {
    item.thumbnail = video.thumbnail;
  }
  return item;
};

export { channelUrl };
