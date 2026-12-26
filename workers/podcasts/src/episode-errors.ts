/* oxlint-disable max-classes-per-file -- the failures of a function that takes one episode, a few lines each. */
// The console page has no use for these, so they stay out of what it loads.
import * as Schema from "effect/Schema";

export class NoSuchEpisode extends Schema.TaggedError<NoSuchEpisode>()(
  "NoSuchEpisode",
  { id: Schema.String }
) {
  override get message() {
    return `No episode is kept under ${this.id}.`;
  }
}

/** The id and the names given are not of one episode, so what a person read is not what would come. */
export class NotThatEpisode extends Schema.TaggedError<NotThatEpisode>()(
  "NotThatEpisode",
  { id: Schema.String }
) {
  override get message() {
    return `The title, the show or whether it is private is not that of the episode ${this.id}, so nothing was copied. Take them from podcasts::episodes::list.`;
  }
}
