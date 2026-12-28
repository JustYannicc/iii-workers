// How a change ends that is neither simply done nor simply refused, and what every one of the
// functions that say so answers when it is done.
import { Schema } from "effect";

import { optional } from "./shapes.ts";

/**
 * A change that did not end as it was asked for, by a code a page can branch on. A function that is new
 * with this one fails otherwise only when it was refused, and then nothing was changed. The edits, which
 * are older, say an open end as they did: ServiceUnavailable, ServiceRefused with a status of 500 and
 * above, or UnexpectedAnswer.
 */
export class NotDone extends Schema.TaggedError<NotDone>()("NotDone", {
  code: Schema.Literals([
    "changed",
    "half_done",
    "head_moved",
    "offline",
    "timeout",
    "unavailable",
  ]).annotate({
    description:
      "changed: the text says something else by now than was, and nothing was changed. head_moved: somebody pushed since sha was read, and nothing was done. offline: GitLab did not answer before the change, or connect did not take it, so nothing was sent. half_done: a part of it is done, or may be, and the rest is not, as reason says; do not send it again as it was. timeout, unavailable: GitLab was asked and did not answer in time, or failed: it may have happened, so look before sending it again.",
  }),
  reason: Schema.String,
}) {
  override get message() {
    return `${this.code}: ${this.reason}`;
  }
}

/** What each of them answers when it is done, beside what is its own. */
export const answered = {
  note: optional(
    Schema.String,
    "A sentence for the person, also when all went well."
  ),
  unchanged: Schema.Boolean.annotate({
    description:
      "true: this call changed nothing, since it was so already. A text given along was not sent.",
  }),
};

/** The same for a function that is older than this. */
export const toldOnly = {
  note: answered.note,
  unchanged: optional(
    Schema.Boolean,
    "true: it was so already, and nothing was sent. An older worker leaves it out."
  ),
};
/** What an edit answers beside the thing as it is now: what it was before, and whether it changed. */
export const edited = <S extends Schema.Top>(thing: S) => ({
  before: thing,
  ...toldOnly,
});
