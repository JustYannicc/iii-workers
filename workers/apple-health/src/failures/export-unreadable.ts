import { Schema } from "effect";

/** An export a read asked for could not be opened or read: why, never the bucket or key. */
export class ExportUnreadable extends Schema.TaggedError<ExportUnreadable>()(
  "ExportUnreadable",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}
