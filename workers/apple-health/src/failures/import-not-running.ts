import { Schema } from "effect";

/** The import asked to stop already ended, or ran in a process before this one. */
export class ImportNotRunning extends Schema.TaggedError<ImportNotRunning>()(
  "ImportNotRunning",
  { import: Schema.String, status: Schema.String }
) {
  override get message() {
    return `Import ${this.import} is not running (${this.status}); there is nothing to stop.`;
  }
}
