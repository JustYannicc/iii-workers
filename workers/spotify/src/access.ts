// Who can open a playlist and who can change it. Changing that waits for the person's approval, so
// the functions that run without asking refuse it, naming the one that asks.
import { Schema } from "effect";

import type { Playlist } from "./shapes.ts";

/** The function that sets who can open and change a playlist. */
export const SET_ACCESS = "spotify::playlists::set-access";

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
}) {
  override get message() {
    return `Nothing was changed: who can open or change a playlist is for the person to approve. ${this.function_id} sets it, once they approved exactly that call.`;
  }
}
