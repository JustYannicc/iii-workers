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
import { approvalLine, asked, cutList, line } from "person-approval/line";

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
  description:
    "Saves tracks, albums, shows or episodes to a Spotify account's library: Liked Songs for a track. Saving what is already there changes nothing.",
  error: Failure,
  id: "spotify::library::save",
  input: Schema.Struct({
    account,
    uris: uris("What to save: up to 40 tracks, albums, shows or episodes."),
  }),
  onBehalf: "nobody_else",
  output: Changed,
});

const REMOVE = { id: "spotify::library::remove" };

/** The input of the change, held to the line the person reads. */
export const removal = asked(
  Schema.Struct({
    account,
    items: Schema.Array(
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
      }),
  }),
  ({ account: named, items }) => {
    const names = cutList(items.map(({ name_now }) => name_now));
    return approvalLine(
      items.length === 1
        ? line`Take ${names} out of your Spotify library. When it was saved is lost: saving it again gives it a new date`
        : line`Take ${items.length} things out of your Spotify library: ${names}. When they were saved is lost: saving them again gives them a new date`,
      { account: named }
    );
  }
);

export const removeFromLibrary = defineFunction({
  ...REMOVE,
  approvalDescribe: describeId(REMOVE),
  description:
    "Takes tracks, albums, shows or episodes out of a Spotify account's library, once the person approved exactly this call. When each was saved is lost for good: Spotify takes no date with what is saved, so saving one again gives it a new one and another place, such as in Liked Songs.",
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
  description:
    "Follows an artist from a Spotify account; the person's profile shows it.",
  error: Failure,
  id: "spotify::artists::follow",
  input: OneArtist,
  onBehalf: "nobody_else",
  output: Schema.Struct({ id: SpotifyId }),
});

export const unfollowArtist = defineFunction({
  description: "Stops following an artist from a Spotify account.",
  error: Failure,
  id: "spotify::artists::unfollow",
  input: OneArtist,
  onBehalf: "nobody_else",
  output: Schema.Struct({ id: SpotifyId }),
});

export const checkLibrary = defineFunction({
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
