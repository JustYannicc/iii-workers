// What the person listens to: the artists they follow, what they played last, and what they play
// most. All of it is read; following is in approved.contracts.ts.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { LATER_RIGHT, service } from "./service.ts";
import {
  Artist,
  limitUpTo,
  NextOffset,
  NonNegativeInt,
  offset,
  optional,
  SpotifyId,
  Track,
} from "./shapes.ts";

const { account, Failure } = service;

export const listFollowedArtists = defineFunction({
  title: "List artists you follow",
  description: `Lists the artists a Spotify account follows. ${LATER_RIGHT}`,
  error: Failure,
  id: "spotify::followed-artists::list",
  input: Schema.Struct({
    account,
    after: optional(
      SpotifyId,
      "next_after of the previous page, to read the page after it."
    ),
    limit: limitUpTo(50, 20),
  }),
  output: Schema.Struct({
    artists: Schema.Array(Artist),
    next_after: Schema.NullOr(Schema.String).annotate({
      description:
        "Pass as after to read the next page; null on the last page.",
    }),
  }),
  readOnly: true,
});

export const listRecentlyPlayed = defineFunction({
  title: "List what you played last",
  description: `Lists the tracks a Spotify account played last, the newest first. Spotify leaves out podcast episodes. ${LATER_RIGHT}`,
  error: Failure,
  id: "spotify::recently-played::list",
  input: Schema.Struct({
    account,
    after: optional(
      NonNegativeInt,
      "Only what was played after this moment, in Unix milliseconds. Not with before."
    ),
    before: optional(
      NonNegativeInt,
      "Only what was played before this moment, in Unix milliseconds: next_before of the previous page. Not with after."
    ),
    limit: limitUpTo(50, 20),
  }).check(
    Schema.makeFilter(({ after, before }) =>
      after !== undefined && before !== undefined
        ? "give after or before, not both"
        : true
    )
  ),
  output: Schema.Struct({
    next_before: Schema.NullOr(Schema.Int).annotate({
      description:
        "Pass as before to read what was played earlier; null when Spotify has no more, and when after was given.",
    }),
    played: Schema.Array(
      Schema.Struct({
        context_uri: Schema.NullOr(Schema.String).annotate({
          description:
            "The album, playlist or artist it was played from; null when Spotify names none.",
        }),
        played_at: Schema.String,
        track: Track,
      })
    ),
  }),
  readOnly: true,
});

const top = {
  account,
  limit: limitUpTo(50, 20),
  offset,
  over: optional(
    Schema.Literals(["four_weeks", "six_months", "year"]),
    "Over how long: about four weeks, six months (unless given) or a year."
  ),
};

export const listTopTracks = defineFunction({
  title: "List your top tracks",
  description: `Lists the tracks a Spotify account plays most, by Spotify's own reckoning. ${LATER_RIGHT}`,
  error: Failure,
  id: "spotify::top-tracks::list",
  input: Schema.Struct(top),
  output: Schema.Struct({
    next_offset: NextOffset,
    total: Schema.Int,
    tracks: Schema.Array(Track),
  }),
  readOnly: true,
});

export const listTopArtists = defineFunction({
  title: "List your top artists",
  description: `Lists the artists a Spotify account plays most, by Spotify's own reckoning. ${LATER_RIGHT}`,
  error: Failure,
  id: "spotify::top-artists::list",
  input: Schema.Struct(top),
  output: Schema.Struct({
    artists: Schema.Array(Artist),
    next_offset: NextOffset,
    total: Schema.Int,
  }),
  readOnly: true,
});
