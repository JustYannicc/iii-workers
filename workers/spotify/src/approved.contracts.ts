// What others can see: whom the person follows, which their profile shows and the artist's count
// holds, and how a playlist is called, which anyone it is shared with reads. Each runs only on the
// person's approval of exactly that call (`onBehalf: "sends"`).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import { service } from "./service.ts";
import { optional, Playlist, SpotifyId } from "./shapes.ts";

const { account, Failure } = service;

/**
 * A call the person approved names something other than what its id points to: the artist or
 * playlist is called otherwise than the person was shown. Nothing was changed. It never says the
 * name: that is the person's, a failure ends up in traces, and the caller has it.
 */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    id: Schema.String,
    what: Schema.Literals(["artist", "playlist"]),
  }
) {
  override get message() {
    return `The ${this.what} ${this.id} is called otherwise than this call says, which is what the person approved: nothing was changed. Read it again and ask with the name it has now.`;
  }
}

/** What a function whose effect others can see can fail with. */
export const SendFailure = Schema.Union([
  Failure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

const nameNow = (what: string) =>
  Schema.String.annotate({
    description: `The ${what}'s name as it is now. The person reads it when approving, and nothing changes when the id names another.`,
  });

const Followed = Schema.Struct({
  account,
  id: SpotifyId.annotate({ description: "The artist's id." }),
  name_now: nameNow("artist"),
});

export const followArtist = defineFunction({
  approvalDescribe: describeId({ id: "spotify::artists::follow" }),
  description:
    "Follows an artist from a Spotify account. The person's profile shows it, so it runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "spotify::artists::follow",
  input: Followed,
  onBehalf: "sends",
  output: Schema.Struct({ id: SpotifyId }),
});

export const unfollowArtist = defineFunction({
  approvalDescribe: describeId({ id: "spotify::artists::unfollow" }),
  description:
    "Stops following an artist from a Spotify account. The person's profile shows it, so it runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "spotify::artists::unfollow",
  input: Followed,
  onBehalf: "sends",
  output: Schema.Struct({ id: SpotifyId }),
});

export const updatePlaylist = defineFunction({
  approvalDescribe: describeId({ id: "spotify::playlists::update" }),
  description:
    "Renames one of the person's own playlists, changes its description, makes it public (anyone with the link can open it) or private (only the person and people they invite can), or lets others change it; fields left out stay. Others may see the playlist, so it runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "spotify::playlists::update",
  input: Schema.Struct({
    account,
    collaborative: optional(
      Schema.Boolean,
      "Whether others may change it. A collaborative playlist must not be public."
    ),
    description: optional(
      Schema.NonEmptyString,
      "The new text under its name."
    ),
    id: SpotifyId.annotate({ description: "The playlist's id." }),
    name: optional(Schema.NonEmptyString, "The playlist's new name."),
    name_now: nameNow("playlist"),
    public: optional(
      Schema.Boolean,
      "true makes it public: anyone with the link can open it. false makes it private: only the person and people they invite can."
    ),
  }).check(
    Schema.makeFilter(({ collaborative, description, name, public: shown }) => {
      if (collaborative === true && shown === true) {
        return "a collaborative playlist must not be public";
      }
      return [collaborative, description, name, shown].some(
        (value) => value !== undefined
      )
        ? true
        : "give at least one of name, description, public and collaborative";
    })
  ),
  onBehalf: "sends",
  output: Schema.Struct({ id: Playlist.fields.id }),
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeFollowArtist = describeContract(followArtist);
export const describeUnfollowArtist = describeContract(unfollowArtist);
export const describeUpdatePlaylist = describeContract(updatePlaylist);
