// Why a playlist the person approved to delete was left alone. It holds no name, since a failure
// ends up in traces.
import { Schema } from "effect";

/** The playlist is not called what the person approving its deletion read. Nothing was deleted. */
export class NotThatPlaylist extends Schema.TaggedError<NotThatPlaylist>()(
  "NotThatPlaylist",
  { id: Schema.String }
) {
  override get message() {
    return `Plex playlist ${this.id} is not called what the person read, or is gone: nothing was deleted. Read its name again with watching::lists::list.`;
  }
}
