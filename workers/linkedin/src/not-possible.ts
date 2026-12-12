// The failure of something a person does in LinkedIn's app that no route does for an agent.
import { Schema } from "effect";

/** Something a person does in LinkedIn's app that no route does for an agent, and why. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  { reason: Schema.String }
) {
  override get message() {
    return `Not possible for an agent: ${this.reason}.`;
  }
}
