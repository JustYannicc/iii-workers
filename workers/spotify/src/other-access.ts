// Others report playlists that are public when they are read later, though they were asked for as
// private (https://github.com/magpern/classbeat/issues/1155), so a change is read again and held to
// what was asked.
import { Schema } from "effect";

import { Access } from "./access.ts";

const SAYS = {
  collaborative: "says that everyone who can open it can change it",
  private: "says that it is private",
  public: "says that it is public, so anyone with the link can open it",
  unknown: "did not say who can open it now",
} as const;

/** A playlist whose access is not what was asked for, or could not be checked. It was sent. */
export class OtherAccess extends Schema.TaggedError<OtherAccess>()(
  "OtherAccess",
  {
    access: Schema.Literals([...Access.literals, "unknown"]).annotate({
      description: "What Spotify says of it now; unknown when it did not.",
    }),
    id: Schema.String,
    made: Schema.Boolean.annotate({
      description:
        "true when the playlist is new and exists now: do not make it again.",
    }),
  }
) {
  override get message() {
    const said = `Spotify ${SAYS[this.access]}`;
    return this.made
      ? `The playlist ${this.id} was made and exists now, but ${said}, although it was asked for as private and closing it again was tried. Do not make it again: the person makes it private in Spotify's app.`
      : `The change of who can open the playlist ${this.id} was sent, but ${said}. Look at it before trying again; the person can set it in Spotify's app.`;
  }
}
