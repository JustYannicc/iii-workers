// Who can open a playlist and who can change it: letting others in shows them something new, and
// shutting them out takes something from them. Either runs only on the person's approval of exactly
// that call (`onBehalf: "sends"`).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { approvalLine, asked, cutSized, line, own } from "person-approval/line";

import { Access, SET_ACCESS } from "./access.ts";
import { OtherAccess } from "./other-access.ts";
import { service } from "./service.ts";
import { Playlist, SpotifyId } from "./shapes.ts";

const { account, Failure } = service;

/**
 * A call says something to the person that Spotify does not: what a thing is called, or for a playlist
 * what it holds or who can open it now. Nothing was changed. It never says the name: that is the person's,
 * a failure ends up in traces, and the caller has it.
 */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    id: Schema.String,
    what: Schema.Literals(["album", "episode", "playlist", "show", "track"]),
  }
) {
  override get message() {
    const how =
      this.what === "playlist"
        ? "is called otherwise, holds other items, or is open to others than this call says"
        : "is called otherwise than this call says";
    return `The ${this.what} ${this.id} ${how}, which is what the person reads: nothing was changed. Read it again and ask with what it is now.`;
  }
}

const THEN = {
  collaborative:
    "Let everyone who can open it add, remove and reorder its songs",
  private: "Make private: only you and people you invite can open it",
  public:
    "Make PUBLIC: anyone with the link can open it, search finds it, it may show on your profile",
} as const;

/** What others lose by it. */
const NO_LONGER = {
  collaborative: "; others can no longer change it",
  private: "",
  public: "; others with only the link no longer can open it",
} as const;

/** The input of the change, held to the line the person reads. */
export const accessChange = asked(
  Schema.Struct({
    access: Access.annotate({
      description:
        "private: only the person and people they invite can open it. public: anyone with the link can open it, search finds it by its name, and it may show on the person's profile. collaborative: private, and everyone who can open it can add, remove and reorder its songs.",
    }),
    access_now: Access.annotate({
      description:
        "What it is now, from spotify::playlists::get: public when public is true, collaborative when collaborative is true, private when public is false. When public is null Spotify does not say, and it cannot be set here: the person does it in Spotify's app. The person reads who loses access, and nothing changes when it is otherwise.",
    }),
    account,
    id: SpotifyId.annotate({ description: "The playlist's id." }),
    name_now: Schema.String.annotate({
      description:
        "The playlist's name as it is now. The person reads it when approving, and nothing changes when the id names another.",
    }),
  }),
  ({ access, access_now, account: named, id, name_now }) =>
    approvalLine(
      line`${own(THEN[access])}${own(NO_LONGER[access_now])}. Spotify playlist ${cutSized(name_now)}`,
      { account: named, id }
    ),
  ({ access, access_now }) =>
    access === access_now
      ? "it is that already: give another access"
      : undefined
);

export const setPlaylistAccess = defineFunction({
  approvalDescribe: describeId({ id: SET_ACCESS }),
  description:
    "Sets who can open one of the person's own playlists and who can change it: private, public or collaborative. A public one becomes collaborative, and a collaborative one public, by way of private. It runs only after the person approves exactly this call. When it fails with ServiceUnavailable or UnexpectedAnswer it may have changed all the same: look with spotify::playlists::get before asking again.",
  error: Schema.Union([
    Failure,
    NeedsPersonApproval,
    NotWhatWasApproved,
    OtherAccess,
  ]),
  id: SET_ACCESS,
  input: accessChange.input,
  onBehalf: "sends",
  output: Schema.Struct({ access: Access, id: Playlist.fields.id }),
});

/** What the person approving it reads; approval-gate calls it. It changes nothing. */
export const describeSetPlaylistAccess = describeContract({
  ...setPlaylistAccess,
  input: accessChange.described,
});
