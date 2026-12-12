import { Schema } from "effect";

export class ImportRunning extends Schema.TaggedError<ImportRunning>()(
  "ImportRunning",
  { import: Schema.String }
) {
  override get message() {
    return `Import ${this.import} is still running; follow it with apple-health::imports::get.`;
  }
}
