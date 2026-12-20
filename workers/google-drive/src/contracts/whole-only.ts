// A Google file asked for in parts: Drive exports a Doc, Sheet, Slides or Drawing whole.
import { Schema } from "effect";

/** A Google Doc, Sheet, Slides or Drawing, which Drive exports whole and never in parts. */
export class WholeOnly extends Schema.TaggedError<WholeOnly>()("WholeOnly", {
  mime_type: Schema.String,
}) {
  override get message() {
    return `The item is ${this.mime_type}, which Drive exports whole: its bytes cannot be read in parts.`;
  }
}
