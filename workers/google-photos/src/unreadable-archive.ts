// A Takeout archive this worker cannot read inside: not a zip (Takeout also offers .tgz, which
// cannot be read in parts), a broken one, or an entry it does not unpack.
import { Schema } from "effect";

export class UnreadableArchive extends Schema.TaggedError<UnreadableArchive>()(
  "UnreadableArchive",
  { reason: Schema.String }
) {
  override get message() {
    return `The archive cannot be read here: ${this.reason}.`;
  }
}
