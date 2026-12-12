// What the worker offers: one way to tell the person something, whatever calls it (the rules'
// inbox, an approval waiting, an automation). Today it arrives as a message in a chat the person
// already reads, their own; a device that can show it more directly can take its place without
// any caller changing. Callers import this file (`import { notify } from "notify/contracts"`).
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { WriteFailure as MessagesFailure } from "messages/contracts";

/** No chat named as the person's own holds only the person now. */
export class NowhereToTell extends Schema.TaggedError<NowhereToTell>()(
  "NowhereToTell",
  {
    reason: Schema.String,
  }
) {
  override get message() {
    return `nothing was delivered: ${this.reason}`;
  }
}

/**
 * Nowhere to tell the person, or what messages::send fails with: a chat that gained a member
 * between the two checks needs the person's approval there (NeedsPersonApproval), so nothing goes.
 */
export const Failure = Schema.Union([
  NowhereToTell,
  MessagesFailure,
  CallFailed,
]);

const said = (description: string) => Schema.String.annotate({ description });

export const notify = defineFunction({
  description:
    "Tells the person something, in a chat named as their own that holds nobody else: a title, a body, how urgent, a link that opens the thing, and actions to choose from.",
  error: Failure,
  // It writes a plain text, only to a chat named as the person's own that holds nobody else now,
  // checked here and again by messages at the moment it sends.
  guard: { facts: () => ({ effect: "write" as const }) },
  id: "notify::send",
  input: Schema.Struct({
    actions: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          label: said("Such as Approve."),
          link: said("What choosing it opens."),
        })
      ).annotate({
        description: "Choices, each a label and the link that does it.",
      })
    ),
    body: said("What happened, in a sentence or two."),
    link: Schema.optionalKey(said("Where the person sees or does the thing.")),
    title: said("A few words."),
    urgency: Schema.optionalKey(
      Schema.Literals(["low", "normal", "urgent"]).annotate({
        description: "normal unless given; urgent is marked so it stands out.",
      })
    ),
  }),
  output: Schema.Struct({
    chat: said("The chat it was delivered to."),
    message: said("Its id there."),
  }),
});
