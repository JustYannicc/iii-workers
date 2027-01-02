/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Spotify account; without it the default account is used.
// Functions that change nothing say so (`readOnly`); the rest act in the person's name.
// This file has the catalog and the playlists; playback.contracts.ts has devices, playback and
// the queue, saved.contracts.ts the library, listening.contracts.ts what the person listens to,
// and approved.contracts.ts who can open and change a playlist, and removing somebody else's, which
// wait for the person. The rest changes only what is theirs and runs (`onBehalf: "nobody_else"`),
// though not all of it can be taken back here: items taken out of a playlist come back only from
// Spotify's own history of it, by the person's hand. Swapping all of a playlist's items and taking
// things out of the library, which loses when they were saved, ask too.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import {
  approvalLine,
  asked,
  cutNameSized,
  line,
  takesOnly,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { AsksFirst, REMOVE_FOLLOWED, SET_ACCESS } from "./access.ts";
import { NotWhatWasApproved } from "./approved.contracts.ts";
import { OtherAccess } from "./other-access.ts";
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
  describeRemoveFollowedPlaylist,
  describeSetPlaylistAccess,
  NotWhatWasApproved,
  removeFollowedPlaylist,
  setPlaylistAccess,
} from "./approved.contracts.ts";
export { AsksFirst } from "./access.ts";
export { OtherAccess } from "./other-access.ts";
export {
  listFollowedArtists,
  listRecentlyPlayed,
  listTopArtists,
  listTopTracks,
} from "./listening.contracts.ts";
export {
  checkLibrary,
  describeRemoveFromLibrary,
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

export const SearchType = Schema.Literals([
  "track",
  "album",
  "artist",
  "playlist",
]);
export const USUAL_SEARCH = 5;
const SearchPage = Schema.Struct({
  more: Schema.Boolean.annotate({
    description:
      "True when Spotify offers another page or counts more matches beyond this page.",
  }),
  next_offset: Schema.NullOr(Schema.Int).annotate({
    description:
      "Pass as offset for this type alone, or narrow the search if this is null and more is true.",
  }),
  total: Schema.Int.annotate({
    description:
      "How many matches Spotify counts for this type, including withheld playlists.",
  }),
});

export const search = defineFunction({
  title: "Search Spotify",
  description:
    "Searches Spotify's catalog for tracks, albums, artists or playlists. Use field filters in the query, such as artist:Radiohead album:'OK Computer'.",
  error: Failure,
  id: "spotify::catalog::search",
  input: Schema.Struct({
    account,
    limit: limitUpTo(10, USUAL_SEARCH),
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
    left_out: NonNegativeInt.annotate({
      description: "How many playlists Spotify withheld on this page.",
    }),
    pages: Schema.Struct({
      album: Schema.optionalKey(SearchPage),
      artist: Schema.optionalKey(SearchPage),
      playlist: Schema.optionalKey(SearchPage),
      track: Schema.optionalKey(SearchPage),
    }).annotate({
      description:
        "Where to continue for each kind Spotify returned, keyed by the names in types.",
    }),
    playlists: Schema.optionalKey(Schema.Array(Playlist)),
    tracks: Schema.optionalKey(Schema.Array(Track)),
  }),
  readOnly: true,
});

/** How many playlists Spotify gives in a page when the call names no number. */
export const USUAL_PLAYLISTS = 20;

export const listPlaylists = defineFunction({
  title: "List your playlists",
  description:
    "Lists the playlists in a Spotify account's library: the ones the person made and the ones they follow. A page can be empty though more follow: go on until next_offset is null.",
  error: Failure,
  id: "spotify::playlists::list",
  input: Schema.Struct({
    account,
    limit: limitUpTo(50, USUAL_PLAYLISTS),
    offset,
  }),
  output: Schema.Struct({
    left_out: Schema.Int.annotate({
      description:
        "How many entries of this page are not among playlists, since Spotify leaves them empty. They count in total.",
    }),
    next_offset: NextOffset,
    playlists: Schema.Array(Playlist),
    total: Schema.Int,
  }),
  readOnly: true,
});

export const getPlaylist = defineFunction({
  title: "Show a playlist",
  description:
    "Reads one playlist: its name, description, owner, version and how many items it holds. Its items come from spotify::playlist-items::list.",
  error: Failure,
  id: "spotify::playlists::get",
  input: Schema.Struct({ account, id: playlistId }),
  output: Playlist,
  readOnly: true,
});

export const createPlaylist = defineFunction({
  title: "Create a playlist",
  description: `Creates an empty, private playlist in a Spotify account. Add to it with spotify::playlist-items::add. A public or collaborative one fails with AsksFirst, making nothing: make it private, then ${SET_ACCESS} opens it once the person approved it. It fails with OtherAccess when Spotify does not say afterwards that it is private, though it was closed again: the playlist exists, so do not make it again. When it fails with ServiceUnavailable or UnexpectedAnswer it may exist too: look with spotify::playlists::list before asking again.`,
  error: Schema.Union([RunsOrAsks, OtherAccess]),
  id: "spotify::playlists::create",
  input: takesOnly(
    Schema.Struct({
      account,
      collaborative: optional(
        Schema.Boolean,
        `false, which it is unless given. true is not taken here: ${SET_ACCESS} does that.`
      ),
      description: optional(Schema.String, "Shown under its name."),
      name: Schema.NonEmptyString,
      public: optional(
        Schema.Boolean,
        `false, which it is unless given: only the person and people they invite can open it. true is not taken here: ${SET_ACCESS} does that.`
      ),
    })
  ),
  onBehalf: "nobody_else",
  output: Playlist,
});

export const updatePlaylist = defineFunction({
  title: "Change a playlist",
  description: `Renames one of the person's own playlists or changes its description; fields left out stay. The old words come back as before: read the playlist first when they matter, since an answer that is lost loses them too. Who can open or change it fails with AsksFirst, changing nothing: ${SET_ACCESS} sets that.`,
  error: RunsOrAsks,
  id: "spotify::playlists::update",
  input: takesOnly(
    Schema.Struct({
      account,
      collaborative: optional(
        Schema.Boolean,
        `Not taken here: ${SET_ACCESS} sets who can change it.`
      ),
      description: optional(
        Schema.NonEmptyString,
        "The new text under its name."
      ),
      id: playlistId,
      name: optional(Schema.NonEmptyString, "The playlist's new name."),
      public: optional(
        Schema.Boolean,
        `Not taken here: ${SET_ACCESS} sets who can open it.`
      ),
    })
  ).check(
    Schema.makeFilter((input) =>
      [input.collaborative, input.description, input.name, input.public].some(
        (value) => value !== undefined
      )
        ? true
        : "give at least one of name and description"
    )
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    before: Schema.Struct({
      description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      name: Schema.optionalKey(Schema.String),
    }).annotate({
      description:
        "The words this call replaced, as they were just before: give them back to undo it. A description that is empty or null cannot be given back, since Spotify takes no empty one: a first description can only be removed in Spotify's app.",
    }),
    id: SpotifyId,
  }),
});

export const removePlaylist = defineFunction({
  title: "Remove a playlist",
  description: `Removes one of the person's own playlists from a Spotify account's library, as Delete does in Spotify's apps. Spotify keeps it for anyone else who follows it, and gives it back to the person for 90 days, on the account page of its website. Somebody else's, or one Spotify does not name to apps, fails with AsksFirst, changing nothing: ${REMOVE_FOLLOWED} does that.`,
  error: RunsOrAsks,
  id: "spotify::playlists::remove",
  input: takesOnly(Schema.Struct({ account, id: playlistId })),
  keeps:
    "Spotify gives the person their own playlist back for 90 days, on its website.",
  onBehalf: "nobody_else",
  output: Schema.Struct({ id: SpotifyId }),
});

export const listPlaylistItems = defineFunction({
  title: "List what a playlist holds",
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
  title: "Add to a playlist",
  description: "Adds tracks or episodes to a playlist.",
  error: Failure,
  id: "spotify::playlist-items::add",
  input: takesOnly(
    Schema.Struct({
      account,
      id: playlistId,
      position,
      uris: Uris(100, "What to add, in order: up to 100 tracks or episodes."),
    })
  ),
  onBehalf: "nobody_else",
  output: Snapshot,
});

export const reorderPlaylistItems = defineFunction({
  title: "Move tracks in a playlist",
  description:
    "Moves a run of items within a playlist: range_length items starting at range_start go before the item now at insert_before.",
  error: Failure,
  id: "spotify::playlist-items::reorder",
  input: takesOnly(
    Schema.Struct({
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
    })
  ),
  onBehalf: "nobody_else",
  output: Snapshot,
});

const REPLACE_ITEMS = { id: "spotify::playlist-items::replace" };

/** What becomes of a playlist whose items are replaced. */
const swapped = (items: number | null, coming: number, named: Said) => {
  if (items === 0) {
    return coming === 0
      ? line`Leave ${named} empty, as it is now`
      : line`Put ${coming} in ${named}, which is empty now`;
  }
  const several =
    items === null
      ? line`every song and episode, however many,`
      : line`all ${items} songs and episodes`;
  return line`Take ${items === 1 ? line`the one song or episode` : several} out of ${named} and ${coming === 0 ? line`leave it empty` : line`put ${coming} in`}. For 30 days you can bring back what was in it from its History in Spotify's phone app`;
};

/** The input of the change, held to the line the person reads. */
export const itemsSwap = asked(
  Schema.Struct({
    account,
    id: playlistId,
    items_now: Schema.NullOr(NonNegativeInt).annotate({
      description:
        "How many items it holds now, items_total of spotify::playlists::get, null included. The person reads it when asked, and nothing changes when it is another number.",
    }),
    name_now: Schema.String.annotate({
      description:
        "The playlist's name as it is now. The person reads it when asked, and nothing changes when the id names another.",
    }),
    snapshot_id: Schema.String.annotate({
      description:
        "The playlist's version now, from spotify::playlists::get. Nothing changes when it is another: its items were changed since.",
    }),
    uris: Schema.Array(PlayableRef)
      .check(Schema.isMaxLength(100))
      .annotate({ description: "The playlist's new items: up to 100." }),
  }),
  ({ account: named, id, items_now, name_now, uris }) =>
    approvalLine(
      swapped(
        items_now,
        uris.length,
        line`the Spotify playlist ${cutNameSized(name_now)}`
      ),
      { account: named, id }
    )
);

export const replacePlaylistItems = defineFunction({
  title: "Replace everything in a playlist",
  ...REPLACE_ITEMS,
  approvalDescribe: describeId(REPLACE_ITEMS),
  description:
    "Replaces every item of a playlist with the ones given, in their order, once the person approved exactly this call. An empty list empties it. This worker cannot undo it: for 30 days the person can restore an earlier version from its History, in Spotify's app on a phone or tablet.",
  error: Schema.Union([Failure, NeedsPersonApproval, NotWhatWasApproved]),
  input: itemsSwap.input,
  onBehalf: "deletes_for_good",
  output: Snapshot,
});

/** What the person approving a replacement reads; it changes nothing. */
export const describeReplacePlaylistItems = describeContract({
  ...replacePlaylistItems,
  input: itemsSwap.described,
});

export const removePlaylistItems = defineFunction({
  title: "Remove from a playlist",
  description:
    "Removes tracks or episodes from a playlist: every place each one appears. This worker cannot undo it: for 30 days the person can restore an earlier version from its History, in Spotify's app on a phone or tablet.",
  error: Failure,
  id: "spotify::playlist-items::remove",
  keeps:
    "For 30 days the playlist's History in Spotify's app gives the version before back.",
  input: takesOnly(
    Schema.Struct({
      account,
      id: playlistId,
      snapshot_id: snapshot,
      uris: Uris(100, "What to remove: up to 100 tracks or episodes."),
    })
  ),
  onBehalf: "nobody_else",
  output: Snapshot,
});
