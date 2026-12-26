// How a deletion for good, or a mailbox's change, fails: the person did not approve exactly that call,
// or its id is not what they read about.
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { Failure } from "../shapes.ts";

/**
 * The id is not the alias, contact or mailbox the person approving read about, or it is gone.
 * Nothing was changed. It holds no address, since a failure ends up in traces.
 */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    id: Schema.Int,
    what: Schema.Literals(["alias", "contact", "mailbox"]),
  }
) {
  override get message() {
    return `The ${this.what} ${this.id} is not the one the person read about, or is gone: nothing was changed. Read it again and ask again.`;
  }
}

export const ApprovedFailure = Schema.Union([
  Failure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);
