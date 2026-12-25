// What a function that runs without asking fails with when it cannot read what it would replace.
// The service's own failure says that the request may have taken effect, which is true of a change
// and not of the look before it. One that asks fails as NotWhatWasApproved (names.ts).
import { Schema } from "effect";

/** The look before a change could not be read, so the change was not sent. */
export class NothingChanged extends Schema.TaggedError<NothingChanged>()(
  "NothingChanged",
  { reason: Schema.Literals(["unreadable"]) }
) {
  override get message() {
    return `Nothing was changed: what Atlassian says is there now, which the change replaces, is ${this.reason}.`;
  }
}
