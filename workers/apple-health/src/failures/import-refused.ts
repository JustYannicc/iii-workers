import { Schema } from "effect";

export class ImportRefused extends Schema.TaggedError<ImportRefused>()(
  "ImportRefused",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}
