/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Spotify account; without it the default account is used.
// Functions that change nothing say so (`readOnly`); the rest act in the person's name.
// This file has the catalog and the playlists; playback.contracts.ts has devices, playback and
// the queue, saved.contracts.ts the library, listening.contracts.ts what the person listens to,
// and approved.contracts.ts what others can see, which waits for the person.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { service } from "./service.ts";
import {
  Album,
  Artist,
  limitUpTo,
  NonNegativeInt,
  NextOffset,
  offset,
  optional,
  Playlist,
  PlaylistItem,
  PlayableRef,
  searchOffset,
  SpotifyId,
  Track,
} from "./shapes.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { NeedsPersonApproval } from "person-approval/contract";
export {
  describeFollowArtist,
  describeUnfollowArtist,
  describeUpdatePlaylist,
  followArtist,
  NotWhatWasApproved,
  unfollowArtist,
  updatePlaylist,
} from "./approved.contracts.ts";
export {
  listFollowedArtists,
  listRecentlyPlayed,
  listTopArtists,
  listTopTracks,
} from "./listening.contracts.ts";
export {
  checkLibrary,
  listSavedAlbums,
  listSavedEpisodes,
  listSavedShows,
  listSavedTracks,
  removeFromLibrary,
  saveToLibrary,
} from "./saved.contracts.ts";
export {
  Accepted,
  addToQueue,
  getPlayback,
  getQueue,
  listDevices,
  next,
  pause,
  play,
  Playback,
  previous,
  Repeat,
  repeat,
  seek,
  shuffle,
  transfer,
  volume,
} from "./playback.contracts.ts";
export {
  Album,
  Artist,
  Device,
  Episode,
  Playable,
  Playlist,
  PlaylistItem,
  ContextRef,
  PlayableRef,
  Show,
  SpotifyId,
  Track,
} from "./shapes.ts";

/** What any Spotify function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

const playlistId = SpotifyId.annotate({
  description:
    "The playlist's id, as in its link open.spotify.com/playlist/<id> or its URI spotify:playlist:<id>.",
});
const snapshot = optional(
  Schema.String,
  "The snapshot_id the change was planned against. Spotify then applies it to that version even if the playlist changed since."
);
/** What a change to a playlist's items returns: the playlist's new version. */
export const Snapshot = Schema.Struct({
  snapshot_id: Schema.String.annotate({
    description: "The playlist's version after the change.",
  }),
});
const Uris = (most: number, description: string) =>
  Schema.Array(PlayableRef)
    .check(Schema.isMinLength(1), Schema.isMaxLength(most))
    .annotate({ description });

const SearchType = Schema.Literals(["track", "album", "artist", "playlist"]);

export const search = defineFunction({
  description:
    "Searches Spotify's catalog for tracks, albums, artists or playlists. Use field filters in the query, such as artist:Radiohead album:'OK Computer'.",
  error: Failure,
  id: "spotify::catalog::search",
  input: Schema.Struct({
    account,
    limit: limitUpTo(10, 5),
    offset: searchOffset,
    query: Schema.NonEmptyString.annotate({
      description:
        "What to look for. Filters: artist:, album:, track:, year: (or a range such as 1990-1999), genre:, isrc:, upc:.",
    }),
    types: optional(
      Schema.Array(SearchType).check(Schema.isMinLength(1)),
      "What kinds of things to find. Tracks only unless given."
    ),
  }),
  output: Schema.Struct({
    albums: Schema.optionalKey(Schema.Array(Album)),
    artists: Schema.optionalKey(Schema.Array(Artist)),
    playlists: Schema.optionalKey(Schema.Array(Playlist)),
    tracks: Schema.optionalKey(Schema.Array(Track)),
  }),
  readOnly: true,
});

export const listPlaylists = defineFunction({
  description:
    "Lists the playlists in a Spotify account's library: the ones the person made and the ones they follow.",
  error: Failure,
  id: "spotify::playlists::list",
  input: Schema.Struct({ account, limit: limitUpTo(50, 20), offset }),
  output: Schema.Struct({
    next_offset: NextOffset,
    playlists: Schema.Array(Playlist),
    total: Schema.Int,
  }),
  readOnly: true,
});

export const getPlaylist = defineFunction({
  description:
    "Reads one playlist: its name, description, owner, version and how many items it holds. Its items come from spotify::playlist-items::list.",
  error: Failure,
  id: "spotify::playlists::get",
  input: Schema.Struct({ account, id: playlistId }),
  output: Playlist,
  readOnly: true,
});

export const createPlaylist = defineFunction({
  description:
    "Creates an empty playlist in a Spotify account. Add to it with spotify::playlist-items::add.",
  error: Failure,
  id: "spotify::playlists::create",
  input: Schema.Struct({
    account,
    collaborative: optional(
      Schema.Boolean,
      "Whether others may change it. A collaborative playlist must not be public."
    ),
    description: optional(Schema.String, "Shown under its name."),
    name: Schema.NonEmptyString,
    public: optional(
      Schema.Boolean,
      "true makes it public: anyone with the link can open it. Private unless given: only the person and people they invite can."
    ),
  }),
  output: Playlist,
});

export const removePlaylist = defineFunction({
  description:
    "Removes a playlist from a Spotify account's library, as Delete does in Spotify's apps. Spotify keeps the playlist for anyone else who follows it.",
  error: Failure,
  id: "spotify::playlists::remove",
  input: Schema.Struct({ account, id: playlistId }),
  output: Schema.Struct({ id: SpotifyId }),
});

export const listPlaylistItems = defineFunction({
  description:
    "Lists the tracks and episodes of a playlist, in order. It works for any playlist the person can open, but not for one Spotify itself owns.",
  error: Failure,
  id: "spotify::playlist-items::list",
  input: Schema.Struct({
    account,
    id: playlistId,
    limit: limitUpTo(50, 50),
    offset,
  }),
  output: Schema.Struct({
    items: Schema.Array(PlaylistItem),
    next_offset: NextOffset,
    total: Schema.Int,
  }),
  readOnly: true,
});

const position = optional(
  NonNegativeInt,
  "Where to put them, counting from 0. At the end unless given."
);

export const addPlaylistItems = defineFunction({
  description: "Adds tracks or episodes to a playlist.",
  error: Failure,
  id: "spotify::playlist-items::add",
  input: Schema.Struct({
    account,
    id: playlistId,
    position,
    uris: Uris(100, "What to add, in order: up to 100 tracks or episodes."),
  }),
  output: Snapshot,
});

export const reorderPlaylistItems = defineFunction({
  description:
    "Moves a run of items within a playlist: range_length items starting at range_start go before the item now at insert_before.",
  error: Failure,
  id: "spotify::playlist-items::reorder",
  input: Schema.Struct({
    account,
    id: playlistId,
    insert_before: NonNegativeInt.annotate({
      description:
        "The position to move them before, counting from 0. The number of items moves them to the end.",
    }),
    range_length: optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      "How many items to move. 1 unless given."
    ),
    range_start: NonNegativeInt.annotate({
      description: "The position of the first item to move, counting from 0.",
    }),
    snapshot_id: snapshot,
  }),
  output: Snapshot,
});

export const replacePlaylistItems = defineFunction({
  description:
    "Replaces every item of a playlist with the ones given, in their order. An empty list empties it.",
  error: Failure,
  id: "spotify::playlist-items::replace",
  input: Schema.Struct({
    account,
    id: playlistId,
    uris: Schema.Array(PlayableRef)
      .check(Schema.isMaxLength(100))
      .annotate({ description: "The playlist's new items: up to 100." }),
  }),
  output: Snapshot,
});

export const removePlaylistItems = defineFunction({
  description:
    "Removes tracks or episodes from a playlist: every place each one appears.",
  error: Failure,
  id: "spotify::playlist-items::remove",
  input: Schema.Struct({
    account,
    id: playlistId,
    snapshot_id: snapshot,
    uris: Uris(100, "What to remove: up to 100 tracks or episodes."),
  }),
  output: Snapshot,
});
