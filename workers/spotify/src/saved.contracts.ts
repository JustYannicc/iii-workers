// The person's library: saving to it, removing from it, following artists, and reading what is in
// it. It is their own, though their profile shows the artists they follow.
// Since February 2026 Spotify has one path for saving and removing anything (PUT and DELETE
// /me/library), which takes no date: what is removed cannot be saved again as of when it was, so a
// removal is a deletion for good, which asks the person first.
// https://developer.spotify.com/personal/documentation/web-api/references/changes/february-2026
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
  count,
  cutList,
  joined,
  line,
  takesOnly,
} from "person-approval/line";

import { NotWhatWasApproved } from "./approved.contracts.ts";
import { LATER_RIGHT, service } from "./service.ts";
import {
  Album,
  Episode,
  limitUpTo,
  NextOffset,
  offset,
  SavableRef,
  SaveCheckRef,
  Show,
  SpotifyId,
  Track,
  uriOf,
} from "./shapes.ts";

const { account, Failure } = service;

/** Most things Spotify takes in one change to the library, or one question about it. */
const MOST = 40;

const uris = (description: string) =>
  Schema.Array(SavableRef)
    .check(Schema.isMinLength(1), Schema.isMaxLength(MOST))
    .annotate({ description });

const Changed = Schema.Struct({
  uris: Schema.Array(Schema.String).annotate({
    description: "What was asked for, each as its URI.",
  }),
});

export const saveToLibrary = defineFunction({
  title: "Save to your library",
  description:
    "Saves tracks, albums, shows or episodes to a Spotify account's library: Liked Songs for a track. Saving what is already there changes nothing.",
  error: Failure,
  id: "spotify::library::save",
  input: takesOnly(
    Schema.Struct({
      account,
      uris: uris("What to save: up to 40 tracks, albums, shows or episodes."),
    })
  ),
  onBehalf: "nobody_else",
  output: Changed,
});

const REMOVE = { id: "spotify::library::remove" };

const KINDS = ["track", "album", "show", "episode"] as const;
export type Kind = (typeof KINDS)[number];

/** What a URI of something savable names; the contract takes no other kind. */
const kindOf = (uri: string) =>
  KINDS.find((kind) => uri.startsWith(`spotify:${kind}:`)) ?? "track";

const Items = Schema.Array(
  Schema.Struct({
    name_now: Schema.String.annotate({
      description:
        "What it is called, as Spotify's lists and search give it. The person reads it when asked, and nothing is removed when one is called otherwise.",
    }),
    uri: SavableRef,
  })
)
  .check(Schema.isMinLength(1), Schema.isMaxLength(MOST))
  .annotate({
    description:
      "What to remove: up to 40 tracks, albums, shows or episodes, each with its name.",
  });
type Removing = typeof Items.Type;

/** Those things by kind, only the kinds there are. */
export const byKind = (items: Removing) =>
  KINDS.flatMap((what) => {
    const things = items.flatMap(({ name_now: name, uri: ref }) => {
      const uri = uriOf(ref);
      const id = uri.slice(uri.lastIndexOf(":") + 1);
      return kindOf(uri) === what ? [{ id, name }] : [];
    });
    return things.length === 0 ? [] : [{ things, what }];
  });

/** What a person calls each kind. */
const WORDS = {
  album: "album",
  episode: "episode",
  show: "show",
  track: "song",
} as const;

/** How many of each kind: `2 songs, 1 album`. */
const counted = (items: Removing) =>
  joined(
    byKind(items).map(({ things, what }) => count(things.length, WORDS[what]))
  );

/** The input of the change, held to the line the person reads. */
export const removal = asked(
  Schema.Struct({
    account,
    items: Items,
  }),
  ({ account: named, items }) => {
    const names = cutList(items.map(({ name_now }) => name_now));
    return approvalLine(
      items.length === 1
        ? line`Take ${counted(items)} out of your Spotify library: ${names}. When it was saved is lost: saving it again gives it a new date`
        : line`Take ${counted(items)} out of your Spotify library: ${names}. When they were saved is lost: saving them again gives them a new date`,
      { account: named }
    );
  }
);

export const removeFromLibrary = defineFunction({
  title: "Remove from your library",
  ...REMOVE,
  approvalDescribe: describeId(REMOVE),
  description:
    "Takes tracks, albums, shows or episodes out of a Spotify account's library, once the person approved exactly this call. When each was saved is lost for good: Spotify takes no date with what is saved, so saving one again gives it a new one and another place, such as in Liked Songs. A show that is taken out is no longer followed. When it fails with ServiceUnavailable or UnexpectedAnswer it may have happened all the same: look with spotify::library::check before asking again.",
  error: Schema.Union([Failure, NeedsPersonApproval, NotWhatWasApproved]),
  input: removal.input,
  onBehalf: "deletes_for_good",
  output: Changed,
});

/** What the person approving a removal reads; it changes nothing. */
export const describeRemoveFromLibrary = describeContract({
  ...removeFromLibrary,
  input: removal.described,
});

const OneArtist = Schema.Struct({
  account,
  id: SpotifyId.annotate({ description: "The artist's id." }),
});

export const followArtist = defineFunction({
  title: "Follow an artist",
  description:
    "Follows an artist from a Spotify account; the person's profile shows it.",
  error: Failure,
  id: "spotify::artists::follow",
  input: takesOnly(OneArtist),
  onBehalf: "nobody_else",
  output: Schema.Struct({ id: SpotifyId }),
});

export const unfollowArtist = defineFunction({
  title: "Unfollow an artist",
  description: "Stops following an artist from a Spotify account.",
  error: Failure,
  id: "spotify::artists::unfollow",
  input: takesOnly(OneArtist),
  onBehalf: "nobody_else",
  output: Schema.Struct({ id: SpotifyId }),
});

export const checkLibrary = defineFunction({
  title: "Check what's in your library",
  description: `Says which tracks, albums, shows, episodes or playlists are in a Spotify account's library, and which artists it follows. ${LATER_RIGHT}`,
  error: Failure,
  id: "spotify::library::check",
  input: Schema.Struct({
    account,
    uris: Schema.Array(SaveCheckRef)
      .check(Schema.isMinLength(1), Schema.isMaxLength(MOST))
      .annotate({ description: "What to ask about: up to 40 things." }),
  }),
  output: Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        saved: Schema.Boolean.annotate({
          description: "Whether it is saved; for an artist, followed.",
        }),
        uri: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

const input = Schema.Struct({ account, limit: limitUpTo(50, 20), offset });

const added_at = Schema.String.annotate({
  description: "When the person saved it (RFC 3339).",
});

/** One page of saved things, the last saved first. */
const pageWith = <F extends Schema.Struct.Fields>(fields: F) => ({
  ...fields,
  next_offset: NextOffset,
  total: Schema.Int,
});

export const listSavedTracks = defineFunction({
  title: "List your liked songs",
  description: `Lists the tracks a Spotify account saved, its Liked Songs. ${LATER_RIGHT}`,
  error: Failure,
  id: "spotify::saved-tracks::list",
  input,
  output: Schema.Struct(
    pageWith({
      tracks: Schema.Array(Schema.Struct({ added_at, track: Track })),
    })
  ),
  readOnly: true,
});

export const listSavedAlbums = defineFunction({
  title: "List your saved albums",
  description: `Lists the albums a Spotify account saved. ${LATER_RIGHT}`,
  error: Failure,
  id: "spotify::saved-albums::list",
  input,
  output: Schema.Struct(
    pageWith({
      albums: Schema.Array(
        Schema.Struct({
          added_at,
          album: Schema.Struct({
            ...Album.fields,
            artists: Track.fields.artists,
          }),
        })
      ),
    })
  ),
  readOnly: true,
});

export const listSavedShows = defineFunction({
  title: "List your saved podcasts",
  description: `Lists the podcasts and other shows a Spotify account saved. ${LATER_RIGHT}`,
  error: Failure,
  id: "spotify::saved-shows::list",
  input,
  output: Schema.Struct(
    pageWith({
      shows: Schema.Array(Schema.Struct({ added_at, show: Show })),
    })
  ),
  readOnly: true,
});

export const listSavedEpisodes = defineFunction({
  title: "List your saved episodes",
  description: `Lists the podcast episodes a Spotify account saved. ${LATER_RIGHT}`,
  error: Failure,
  id: "spotify::saved-episodes::list",
  input,
  output: Schema.Struct(
    pageWith({
      episodes: Schema.Array(Schema.Struct({ added_at, episode: Episode })),
    })
  ),
  readOnly: true,
});
