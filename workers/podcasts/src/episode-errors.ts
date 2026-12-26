// The failure of a function that takes one episode. The console page has no use for it, so it stays
// out of what the page loads.
import * as Schema from "effect/Schema";

export class NoSuchEpisode extends Schema.TaggedError<NoSuchEpisode>()(
  "NoSuchEpisode",
  { id: Schema.String }
) {
  override get message() {
    return `No episode is kept under ${this.id}.`;
  }
}
