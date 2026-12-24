// The failure of a comment on a line of a diff that GitLab has no place for.
import { Schema } from "effect";

import { optional } from "./shapes.ts";

/** A comment on a line of a diff that was read, for which GitLab has no place. Nothing was posted. */
export class LineNotPlaced extends Schema.TaggedError<LineNotPlaced>()(
  "LineNotPlaced",
  {
    head_sha: Schema.NullOr(Schema.String).annotate({
      description:
        "The merge request's head commit now; null when GitLab has no diff of it.",
    }),
    reason: Schema.String,
    sha: optional(Schema.String, "The head that was given."),
    version: optional(Schema.Int, "The version that was given."),
  }
) {
  override get message() {
    const now =
      this.head_sha === null || this.head_sha === this.sha
        ? ""
        : ` The head is now ${this.head_sha}.`;
    const diff = [
      this.version === undefined ? [] : [`version ${this.version}`],
      this.sha === undefined ? [] : [`head ${this.sha}`],
    ]
      .flat()
      .join(", ");
    return `The comment was not posted on the diff that was read (${diff}): ${this.reason}${now} Read gitlab::mr::diff again and comment on what it shows, with its sha and version.`;
  }
}
