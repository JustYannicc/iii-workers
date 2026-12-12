import { Schema } from "effect";

export class NoSuchImport extends Schema.TaggedError<NoSuchImport>()(
  "NoSuchImport",
  { import: Schema.String }
) {
  override get message() {
    return `No import ${this.import}; apple-health::imports::list names them.`;
  }
}
