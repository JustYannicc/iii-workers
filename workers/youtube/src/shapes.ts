/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// YouTube's answers, cut down to the fields this worker reads, and how each becomes one of the
// watching layer's shapes. Field meanings are from the Data API's resource pages:
// https://developers.google.com/youtube/v3/docs
import { Array as Arr, Effect, Schema } from "effect";
import { Instant } from "watching/backend";
import type { Item, List, Subscription } from "watching/backend";

const text = Schema.optionalKey(Schema.String);

const Thumbnails = Schema.optionalKey(
  Schema.Record(Schema.String, Schema.Struct({ url: Schema.String }))
);

/** A page of anything: its items and the token of the next page. */
export const pageOf = <S extends Schema.Top>(item: S) =>
  Schema.Struct({
    items: Schema.Array(item).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed([]))
    ),
    nextPageToken: text,
  });

const VideoSnippet = Schema.Struct({
  channelId: text,
  channelTitle: text,
  liveBroadcastContent: text,
  publishedAt: text,
  thumbnails: Thumbnails,
  title: Schema.String,
});

export const VideoAnswer = Schema.Struct({
  contentDetails: Schema.optionalKey(Schema.Struct({ duration: text })),
  id: Schema.String,
  // Asked for only by the look behind the events: when a stream or premiere started and ended.
  liveStreamingDetails: Schema.optionalKey(
    Schema.Struct({ actualEndTime: text, actualStartTime: text })
  ),
  snippet: Schema.optionalKey(VideoSnippet),
});
export type VideoAnswer = typeof VideoAnswer.Type;

export const PlaylistItemAnswer = Schema.Struct({
  contentDetails: Schema.optionalKey(
    Schema.Struct({ videoId: text, videoPublishedAt: text })
  ),
  id: Schema.String,
  snippet: Schema.Struct({
    publishedAt: text,
    resourceId: Schema.optionalKey(Schema.Struct({ videoId: text })),
    thumbnails: Thumbnails,
    title: Schema.String,
    videoOwnerChannelId: text,
    videoOwnerChannelTitle: text,
  }),
});
export type PlaylistItemAnswer = typeof PlaylistItemAnswer.Type;

export const PlaylistAnswer = Schema.Struct({
  contentDetails: Schema.optionalKey(
    Schema.Struct({ itemCount: Schema.optionalKey(Schema.Int) })
  ),
  id: Schema.String,
  snippet: Schema.Struct({
    defaultLanguage: text,
    description: text,
    tags: Schema.optionalKey(Schema.Array(Schema.String)),
    title: Schema.String,
  }),
  localizations: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({ description: text, title: Schema.String })
    )
  ),
  status: Schema.optionalKey(Schema.Struct({ privacyStatus: text })),
});
export type PlaylistAnswer = typeof PlaylistAnswer.Type;

export const SubscriptionAnswer = Schema.Struct({
  id: Schema.String,
  snippet: Schema.Struct({
    publishedAt: text,
    resourceId: Schema.Struct({ channelId: Schema.String }),
    thumbnails: Thumbnails,
    title: Schema.String,
  }),
});
export type SubscriptionAnswer = typeof SubscriptionAnswer.Type;

export const ChannelAnswer = Schema.Struct({
  contentDetails: Schema.optionalKey(
    Schema.Struct({
      relatedPlaylists: Schema.optionalKey(Schema.Struct({ uploads: text })),
    })
  ),
  id: Schema.String,
});

export const SearchAnswer = Schema.Struct({
  id: Schema.optionalKey(Schema.Struct({ videoId: text })),
  snippet: Schema.optionalKey(VideoSnippet),
});

export const RatingAnswer = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      rating: Schema.optionalKey(
        Schema.Literals(["like", "dislike", "none", "unspecified"])
      ),
      videoId: Schema.String,
    })
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});

const WEB = "https://www.youtube.com";
export const PLAYS_IN = "YouTube";

export const videoUrl = (id: string) =>
  `${WEB}/watch?v=${encodeURIComponent(id)}`;
export const channelUrl = (id: string) =>
  `${WEB}/channel/${encodeURIComponent(id)}`;
export const playlistUrl = (id: string) =>
  `${WEB}/playlist?list=${encodeURIComponent(id)}`;

/** The largest picture YouTube gave. */
const pictureOf = (
  thumbnails: Readonly<Record<string, { readonly url: string }>> | undefined
) => {
  const sizes = ["maxres", "standard", "high", "medium", "default"];
  return sizes
    .map((size) => thumbnails?.[size]?.url)
    .find((url) => url !== undefined);
};

const DURATION =
  /^P(?:(?<days>\d+)D)?(?:T(?:(?<hours>\d+)H)?(?:(?<minutes>\d+)M)?(?:(?<seconds>\d+)S)?)?$/u;

/** An ISO 8601 duration as YouTube writes it (PT1H2M3S) in seconds; undefined for P0D, a live stream. */
export const secondsOf = (duration: string | undefined): number | undefined => {
  const parts =
    duration === undefined ? undefined : DURATION.exec(duration)?.groups;
  if (parts === undefined) {
    return parts;
  }
  const of = (name: string) => Number(parts[name] ?? 0);
  const total =
    of("days") * 86_400 +
    of("hours") * 3600 +
    of("minutes") * 60 +
    of("seconds");
  return total === 0 ? undefined : total;
};

// T[K] without undefined, in the form TypeScript narrows a value to.
type Defined<T> = { [K in keyof T]?: NonNullable<T[K]> | (T[K] & null) };

/** A copy without the keys whose value is undefined, for the schemas' optional keys. */
const defined = <T extends Record<string, unknown>>(fields: T) => {
  const kept: Defined<T> = {};
  for (const key in fields) {
    if (Object.hasOwn(fields, key)) {
      const value = fields[key];
      if (value !== undefined) {
        kept[key] = value;
      }
    }
  }
  return kept;
};

const channelOf = (id: string | undefined, name: string | undefined) =>
  name === undefined ? undefined : { ...defined({ id }), name };

/** A video, as videos.list answers it. */
export const itemOfVideo = (video: VideoAnswer): Item => {
  const live = video.snippet?.liveBroadcastContent;
  return {
    id: video.id,
    kind: live === "live" || live === "upcoming" ? "stream" : "video",
    plays_in: PLAYS_IN,
    service: "youtube",
    title: video.snippet?.title ?? video.id,
    url: videoUrl(video.id),
    ...defined({
      channel: channelOf(video.snippet?.channelId, video.snippet?.channelTitle),
      duration_seconds: secondsOf(video.contentDetails?.duration),
      live: live === "live" ? true : undefined,
      published_at: video.snippet?.publishedAt,
      thumbnail: pictureOf(video.snippet?.thumbnails),
    }),
  };
};

/** An entry's video, by the first place that names one; an empty name is none. */
export const usableId = ({ contentDetails, snippet }: PlaylistItemAnswer) =>
  [contentDetails?.videoId, snippet.resourceId?.videoId].find(
    (id) => id !== undefined && id !== ""
  );

/** The upload poll uses the first id present, even when it is empty. */
export const videoIdOf = (entry: PlaylistItemAnswer) =>
  entry.contentDetails?.videoId ?? entry.snippet.resourceId?.videoId;

/** A playlist item's video, from what the playlist itself says of it. */
export const itemOfEntry = (
  entry: PlaylistItemAnswer,
  videoId: string
): Item => ({
  id: videoId,
  kind: "video",
  plays_in: PLAYS_IN,
  service: "youtube",
  title: entry.snippet.title,
  url: videoUrl(videoId),
  ...defined({
    channel: channelOf(
      entry.snippet.videoOwnerChannelId,
      entry.snippet.videoOwnerChannelTitle
    ),
    published_at: entry.contentDetails?.videoPublishedAt,
    thumbnail: pictureOf(entry.snippet.thumbnails),
  }),
});

/** What videos.list adds to an item made from a playlist: its length, and whether it is live. */
export const withDetails = (
  item: Item,
  video: VideoAnswer | undefined
): Item => {
  if (video === undefined) {
    return item;
  }
  const detailed = itemOfVideo(video);
  return {
    ...item,
    kind: detailed.kind,
    ...defined({
      duration_seconds: detailed.duration_seconds,
      live: detailed.live,
    }),
  };
};

export const listOfPlaylist = (playlist: PlaylistAnswer): List => ({
  editable: true,
  id: playlist.id,
  kind: "playlist",
  name: playlist.snippet.title,
  service: "youtube",
  url: playlistUrl(playlist.id),
  ...defined({ count: playlist.contentDetails?.itemCount }),
});

const isInstant = Schema.is(Instant);
export const subscriptionOf = (
  subscription: SubscriptionAnswer
): Subscription => {
  const channel = subscription.snippet.resourceId.channelId;
  return {
    id: channel,
    kind: "channel",
    name: subscription.snippet.title,
    service: "youtube",
    url: channelUrl(channel),
    ...defined({
      // Left out when it is no time: a subscription just made must not fail for it.
      since: isInstant(subscription.snippet.publishedAt)
        ? subscription.snippet.publishedAt
        : undefined,
      thumbnail: pictureOf(subscription.snippet.thumbnails),
    }),
  };
};

/** Ids in groups of at most 50, as YouTube takes them in one request. */
export const fifties = <T>(all: readonly T[]) => Arr.chunksOf(all, 50);

/**
 * A page read where an answer missing its part must not pass for "none": `items` is required,
 * and `pageInfo.totalResults` says whether an empty page was meant to hold something.
 */
export const answerOf = <S extends Schema.Top>(item: S) =>
  Schema.Struct({
    items: Schema.Array(item),
    nextPageToken: text,
    pageInfo: Schema.optionalKey(
      Schema.Struct({ totalResults: Schema.optionalKey(Schema.Int) })
    ),
  });

/** An answer with no items that says it holds some: one that could not be read. */
export const emptyButNot = (answer: {
  readonly items: readonly unknown[];
  readonly pageInfo?: { readonly totalResults?: number };
}) => answer.items.length === 0 && (answer.pageInfo?.totalResults ?? 0) > 0;

/** Liked videos. One without an id must not cost the others on its page. */
export const LikedVideos = pageOf(
  Schema.Struct({ ...VideoAnswer.fields, id: text })
);
export const Playlists = pageOf(PlaylistAnswer);
export const PlaylistItems = pageOf(PlaylistItemAnswer);
export const Subscriptions = pageOf(SubscriptionAnswer);
export const Channels = pageOf(ChannelAnswer);
export const SubscriptionsRead = answerOf(SubscriptionAnswer);
export const ChannelsRead = answerOf(ChannelAnswer);
// A zero count can stand for an omitted empty array, but a missing answer says nothing.
export const OwnChannels = Schema.Struct({
  ...ChannelsRead.fields,
  items: Schema.optionalKey(ChannelsRead.fields.items),
});
export const PlaylistItemsRead = answerOf(PlaylistItemAnswer);
export const VideosRead = answerOf(VideoAnswer);
