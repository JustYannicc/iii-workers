// What lets others in: a playlist made public, or one others may change. It runs only on the
// person's approval of exactly that call (`onBehalf: "sends"`).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import { OPEN_UP } from "./asks-first.ts";
import { service } from "./service.ts";
import { Playlist, SpotifyId } from "./shapes.ts";

const { account, Failure } = service;

/**
 * A call the person approved names something other than what its id points to: the playlist is
 * called otherwise than the person was shown. Nothing was changed. It never says the name: that is
 * the person's, a failure ends up in traces, and the caller has it.
 */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  { id: Schema.String }
) {
  override get message() {
    return `The playlist ${this.id} is called otherwise than this call says, which is what the person approved: nothing was changed. Read it again and ask with the name it has now.`;
  }
}

export const openUpPlaylist = defineFunction({
  approvalDescribe: describeId({ id: OPEN_UP }),
  description:
    "Lets others into one of the person's own playlists: makes it public, or lets others change it, which Spotify takes only for a private one. It runs only after the person approves exactly this call; spotify::playlists::update undoes either without asking.",
  error: Schema.Union([Failure, NeedsPersonApproval, NotWhatWasApproved]),
  id: OPEN_UP,
  input: Schema.Struct({
    account,
    id: SpotifyId.annotate({ description: "The playlist's id." }),
    name_now: Schema.String.annotate({
      description:
        "The playlist's name as it is now. The person reads it when approving, and nothing changes when the id names another.",
    }),
    to: Schema.Literals(["anyone", "collaborators"]).annotate({
      description:
        "anyone makes it public: anyone with the link can open it. collaborators lets the people the person invites change it.",
    }),
  }),
  onBehalf: "sends",
  output: Schema.Struct({ id: Playlist.fields.id }),
});

/** What the person approving it reads; approval-gate calls it. It changes nothing. */
export const describeOpenUpPlaylist = describeContract(openUpPlaylist);
