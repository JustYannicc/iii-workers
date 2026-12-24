// Who can open a playlist and who can change it, and whose it is. Changing the first, and removing
// somebody else's, wait for the person's approval, so the functions that run without asking refuse
// both, naming the one that asks.
import { Schema } from "effect";

import type { Playlist } from "./shapes.ts";

/** The function that sets who can open and change a playlist. */
export const SET_ACCESS = "spotify::playlists::set-access";

/** The function that takes somebody else's playlist out of the library. */
export const REMOVE_FOLLOWED = "spotify::playlists::remove-followed";

/** Why each asks, in words that hold nothing of the person's. */
const WHY = {
  access: "who can open or change a playlist is for the person to approve",
  not_named:
    "Spotify does not say what the playlist is called or whose it is (name_now is null there), and gives back only the person's own",
  not_theirs:
    "the playlist is somebody else's, and Spotify gives back only the person's own",
} as const;

export const Access = Schema.Literals(["private", "public", "collaborative"]);
export type AccessNow = typeof Access.Type | "unknown";

/** What Spotify says of it; a collaborative playlist is private too. */
export const accessOf = (
  playlist: Pick<Playlist, "collaborative" | "public">
): AccessNow => {
  if (playlist.public === true) {
    return "public";
  }
  if (playlist.collaborative) {
    return "collaborative";
  }
  return playlist.public === false ? "private" : "unknown";
};

/** The two fields Spotify keeps it in. */
export const fieldsOf = (access: typeof Access.Type) => ({
  collaborative: access === "collaborative",
  public: access === "public",
});

export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that does it, once the person approved exactly that call.",
  }),
  id: Schema.optionalKey(Schema.String).annotate({
    description: "The playlist; left out when the call makes a new one.",
  }),
  reason: Schema.Literals(["access", "not_named", "not_theirs"]).annotate({
    description:
      "access: the call would set who can open or change the playlist. not_theirs: the playlist to remove belongs to somebody else. not_named: Spotify does not say whose it is.",
  }),
}) {
  override get message() {
    return `Nothing was changed: ${WHY[this.reason]}. ${this.function_id} does it, once the person approved exactly that call.`;
  }
}
