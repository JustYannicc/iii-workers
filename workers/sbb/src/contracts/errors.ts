/* oxlint-disable max-classes-per-file -- the worker's failures, one place. */
import { Schema } from "effect";

/**
 * Something a person does in their SBB account that SBB offers no API for: it needs the person's
 * signed-in SBB session or their phone, which the failure names.
 */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { capability: Schema.String, route: Schema.String }
) {
  override get message() {
    return `SBB offers no API for ${this.capability}; it needs ${this.route}.`;
  }
}

/** Something no route can do for an agent. The failure says why and what to do instead. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  {
    capability: Schema.String,
    reason: Schema.String,
  }
) {
  override get message() {
    return `${this.capability} cannot be done from here: ${this.reason}`;
  }
}
