/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Spotify account; without it the default account is used.
// Functions that change nothing say so (`readOnly`); the rest act in the person's name.
// This file has the catalog and the playlists; playback.contracts.ts has devices, playback and
// the queue, saved.contracts.ts the library, listening.contracts.ts what the person listens to,
// and approved.contracts.ts what lets others into a playlist, which waits for the person. Everything
// else can be taken back, so it runs (`onBehalf: "nobody_else"`).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { AsksFirst, OPEN_UP } from "./asks-first.ts";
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
  describeOpenUpPlaylist,
  NotWhatWasApproved,
  openUpPlaylist,
} from "./approved.contracts.ts";
export { AsksFirst } from "./asks-first.ts";
export {
  listFollowedArtists,
  listRecentlyPlayed,
  listTopArtists,
  listTopTracks,
} from "./listening.contracts.ts";
export {
  checkLibrary,
  followArtist,
  listSavedAlbums,
  listSavedEpisodes,
  listSavedShows,
  listSavedTracks,
  removeFromLibrary,
  saveToLibrary,
  unfollowArtist,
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

const RunsOrAsks = Schema.Union([Failure, AsksFirst]);

/** Who else gets in: nobody, from a function that does not ask. */
const closed = {
  collaborative: optional(
    Schema.Boolean,
    `false lets nobody else change it. true is not taken here: ${OPEN_UP} does that.`
  ),
  public: optional(
    Schema.Boolean,
    `false makes it private: only the person and people they invite can open it. true is not taken here: ${OPEN_UP} does that.`
  ),
};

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
  description: `Creates an empty, private playlist in a Spotify account. Add to it with spotify::playlist-items::add. A public or collaborative one fails with AsksFirst, making nothing: make it private, then ${OPEN_UP} opens it up once the person approved it.`,
  error: RunsOrAsks,
  id: "spotify::playlists::create",
  input: Schema.Struct({
    account,
    ...closed,
    description: optional(Schema.String, "Shown under its name."),
    name: Schema.NonEmptyString,
  }),
  onBehalf: "nobody_else",
  output: Playlist,
});

export const updatePlaylist = defineFunction({
  description: `Renames one of the person's own playlists, changes its description, makes it private, or no longer lets others change it; fields left out stay. Making it public or collaborative fails with AsksFirst, changing nothing: ${OPEN_UP} does that.`,
  error: RunsOrAsks,
  id: "spotify::playlists::update",
  input: Schema.Struct({
    account,
    ...closed,
    description: optional(
      Schema.NonEmptyString,
      "The new text under its name."
    ),
    id: playlistId,
    name: optional(Schema.NonEmptyString, "The playlist's new name."),
  }).check(
    Schema.makeFilter((input) =>
      [input.collaborative, input.description, input.name, input.public].some(
        (value) => value !== undefined
      )
        ? true
        : "give at least one of name, description, public and collaborative"
    )
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({ id: SpotifyId }),
});

export const removePlaylist = defineFunction({
  description:
    "Removes a playlist from a Spotify account's library, as Delete does in Spotify's apps. Spotify keeps the playlist for anyone else who follows it, and gives the person their own back for 90 days, on the account page of its website.",
  error: Failure,
  id: "spotify::playlists::remove",
  input: Schema.Struct({ account, id: playlistId }),
  onBehalf: "nobody_else",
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
  onBehalf: "nobody_else",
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
  onBehalf: "nobody_else",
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
  onBehalf: "nobody_else",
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
  onBehalf: "nobody_else",
  output: Snapshot,
});
