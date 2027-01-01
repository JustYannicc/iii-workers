/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes the functions hand out: Spotify's objects cut to the fields this worker stands behind,
// and the references a caller gives. What Spotify answers with besides is dropped.
import { Schema } from "effect";

/** An optional field with its description. */
export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** A Spotify id: base62, as in 4iV5W9uYEdYUVa79Axb7Rh. */
export const SpotifyId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9]{1,64}$/u)
).annotate({ description: "A Spotify id, such as 4iV5W9uYEdYUVa79Axb7Rh." });

/** A whole number from 0 up. */
export const NonNegativeInt = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0)
);

/** What Spotify adds to a read so podcast episodes come back as well as tracks. */
export const TRACKS_AND_EPISODES = "track,episode";

const uriPattern = (kinds: string) =>
  `^spotify:(?:${kinds}):[A-Za-z0-9]{1,64}$`;
const linkPattern = (kinds: string) =>
  `^https://open\\.spotify\\.com/(?:intl-[a-z-]+/)?(${kinds})/([A-Za-z0-9]{1,64})(?:[?#].*)?$`;
const LINK = new RegExp(linkPattern("[a-z]+"), "u");

/**
 * Something of these kinds on Spotify, as its URI (spotify:track:…) or as the link the Share
 * menu copies (https://open.spotify.com/track/…). Functions pass the URI on. One pattern, so the
 * JSON form agents read carries it too.
 */
const refTo = (kinds: string, example: string) =>
  Schema.String.check(
    Schema.isPattern(
      new RegExp(`${uriPattern(kinds)}|${linkPattern(kinds)}`, "u")
    )
  ).annotate({
    description: `A Spotify URI such as ${example}, or the open.spotify.com link of the same thing.`,
  });

/** A track or a podcast episode: what can sit in a playlist or a queue. */
export const PlayableRef = refTo(
  "track|episode",
  "spotify:track:4iV5W9uYEdYUVa79Axb7Rh"
);

/** An album, playlist, artist or show: what playback can start from. */
export const ContextRef = refTo(
  "album|playlist|artist|show",
  "spotify:playlist:37i9dQZF1DXcBWIGoYBM5M"
);

/** What a person saves to their library. An artist is followed instead, by its id. */
export const SavableRef = refTo(
  "track|album|show|episode",
  "spotify:album:4aawyAB9vmqN3uQ7FjRGTy"
);

/** What can be asked about: whether it is saved, or followed for an artist. */
export const SaveCheckRef = refTo(
  "track|album|show|episode|playlist|artist",
  "spotify:track:4iV5W9uYEdYUVa79Axb7Rh"
);

/** The URI of a reference given as a URI or as a link. */
export const uriOf = (ref: string): string => {
  const link = LINK.exec(ref);
  return link === null ? ref : `spotify:${link[1]}:${link[2]}`;
};

// Ids are null for a local file in a playlist, which only the person's own app can play.
const NullableId = Schema.NullOr(Schema.String);

export const Artist = Schema.Struct({
  id: NullableId,
  name: Schema.String,
  uri: Schema.NullOr(Schema.String),
});

export const Album = Schema.Struct({
  id: NullableId,
  name: Schema.String,
  release_date: Schema.optionalKey(Schema.NullOr(Schema.String)),
  uri: Schema.NullOr(Schema.String),
});

export const Track = Schema.Struct({
  album: Schema.optionalKey(Album),
  artists: Schema.Array(Artist),
  duration_ms: Schema.Int,
  explicit: Schema.optionalKey(Schema.Boolean),
  id: NullableId,
  name: Schema.String,
  type: Schema.Literal("track"),
  uri: Schema.String,
});
export type Track = typeof Track.Type;

export const Episode = Schema.Struct({
  duration_ms: Schema.Int,
  id: NullableId,
  name: Schema.String,
  release_date: Schema.optionalKey(Schema.NullOr(Schema.String)),
  show: Schema.optionalKey(
    Schema.Struct({ id: Schema.String, name: Schema.String })
  ),
  type: Schema.Literal("episode"),
  uri: Schema.String,
});

/** A podcast, or another show made of episodes. */
export const Show = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  total_episodes: Schema.optionalKey(Schema.Int),
  uri: Schema.String,
});

/** What plays: a track, or a podcast episode. */
export const Playable = Schema.Union([Track, Episode]);
export type Playable = typeof Playable.Type;

export const Owner = Schema.Struct({
  display_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  id: Schema.String,
});

/** A playlist without its items. */
export const Playlist = Schema.Struct({
  collaborative: Schema.Boolean,
  description: Schema.NullOr(Schema.String),
  id: Schema.String,
  items_total: Schema.NullOr(Schema.Int).annotate({
    description:
      "How many items it holds; null when Spotify does not say, as for a playlist of its own.",
  }),
  name: Schema.String,
  owner: Owner,
  public: Schema.NullOr(Schema.Boolean),
  snapshot_id: Schema.String.annotate({
    description:
      "The playlist's version. Pass it to a change so Spotify applies it to this version.",
  }),
  uri: Schema.String,
});
export type Playlist = typeof Playlist.Type;

// Spotify's API description deprecates a playlist's `tracks` for `items`; an answer may carry
// either, and the count is read from whichever came.
const Count = Schema.Struct({ total: Schema.Int });
export const PlaylistAnswer = Schema.Struct({
  collaborative: Schema.Boolean,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  id: Schema.String,
  items: Schema.optionalKey(Count),
  name: Schema.String,
  owner: Owner,
  public: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  snapshot_id: Schema.String,
  tracks: Schema.optionalKey(Count),
  uri: Schema.String,
});

export const playlistOf = (
  answer: typeof PlaylistAnswer.Type
): typeof Playlist.Type => ({
  collaborative: answer.collaborative,
  description: answer.description ?? null,
  id: answer.id,
  items_total: answer.items?.total ?? answer.tracks?.total ?? null,
  name: answer.name,
  owner: answer.owner,
  public: answer.public ?? null,
  snapshot_id: answer.snapshot_id,
  uri: answer.uri,
});

/** One entry of a playlist. */
export const PlaylistItem = Schema.Struct({
  added_at: Schema.NullOr(Schema.String),
  is_local: Schema.Boolean.annotate({
    description:
      "A file from the person's own computer, playable only in their own Spotify app.",
  }),
  item: Schema.NullOr(Playable).annotate({
    description: "What it is; null when Spotify no longer has it.",
  }),
});

// The same inside an entry: `track` is deprecated for `item`.
export const PlaylistItemAnswer = Schema.Struct({
  added_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  is_local: Schema.optionalKey(Schema.Boolean),
  item: Schema.optionalKey(Schema.NullOr(Playable)),
  track: Schema.optionalKey(Schema.NullOr(Playable)),
});

export const playlistItemOf = (
  answer: typeof PlaylistItemAnswer.Type
): typeof PlaylistItem.Type => ({
  added_at: answer.added_at ?? null,
  is_local: answer.is_local ?? false,
  item: answer.item ?? answer.track ?? null,
});

/** One page of a Spotify list: the items, how many there are in all, and where the next page starts. */
export const pageOf = <S extends Schema.Top>(item: S) =>
  Schema.Struct({
    items: Schema.Array(item),
    next: Schema.NullOr(Schema.String),
    offset: Schema.Int,
    total: Schema.Int,
  });

export const NextOffset = Schema.NullOr(Schema.Int).annotate({
  description: "Pass as offset to read the next page; null on the last page.",
});

/** Where the next page starts, from a page Spotify returned. */
export const nextOffset = (page: {
  readonly next: string | null;
  readonly offset: number;
  readonly items: readonly unknown[];
}) => (page.next === null ? null : page.offset + page.items.length);

export const offset = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 100_000, minimum: 0 })),
  "Where to start, as given by next_offset of the previous page. 0 unless given."
);

/** The last offset Spotify accepts for catalog searches. */
export const LAST_SEARCH_OFFSET = 1000;
export const searchOffset = optional(
  Schema.Int.check(
    Schema.isBetween({ maximum: LAST_SEARCH_OFFSET, minimum: 0 })
  ),
  `Where to start for the selected types, from 0 by default up to ${LAST_SEARCH_OFFSET} using the previous page's next_offset.`
);

export const limitUpTo = (most: number, usual: number) =>
  optional(
    Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })),
    `Most items to return, ${usual} unless given.`
  );

/** A Spotify Connect device: a phone, a computer, a speaker, a TV. */
export const Device = Schema.Struct({
  id: Schema.NullOr(Schema.String).annotate({
    description:
      "Pass as device_id to the playback functions. Null for a device Spotify will not let others control.",
  }),
  is_active: Schema.Boolean.annotate({
    description: "Whether it is the device that plays now.",
  }),
  is_restricted: Schema.Boolean.annotate({
    description: "When true, the Web API cannot control it.",
  }),
  name: Schema.String,
  supports_volume: Schema.optionalKey(Schema.Boolean),
  type: Schema.String.annotate({
    description: "Such as Computer, Smartphone, Speaker, TV.",
  }),
  volume_percent: Schema.NullOr(Schema.Int),
});
