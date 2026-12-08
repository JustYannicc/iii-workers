// The failure of a function whose route is not built yet.
import { Schema } from "effect";

/** Google's API does not offer this to a person's own sign-in; `route` says what will. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability} is not available yet: ${this.reason} Planned route: ${this.route}`;
  }
}
