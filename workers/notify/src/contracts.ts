// What the worker offers: one way to tell the person something, whatever calls it (the rules'
// inbox, an approval waiting, an automation). Today it arrives as a message in a chat the person
// already reads, their own; a device that can show it more directly can take its place without
// any caller changing. Callers import this file (`import { notify } from "notify/contracts"`).
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { Failure as MessagesFailure } from "messages/contracts";

/** No chat named as the person's own holds only the person when it is sent. */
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

/** Nowhere to tell the person, or what messages fails with. */
export const Failure = Schema.Union([
  NowhereToTell,
  MessagesFailure,
  CallFailed,
]);

const said = (description: string) => Schema.String.annotate({ description });

/**
 * Tells the person something through messages::notes::send, their own chat. It reaches nobody but
 * the person, so it needs no approval (sends_to_person): a worker or a schedule may call it
 * unattended.
 */
export const notify = defineFunction({
  description:
    "Tells the person something, in their own chat (messages::notes::send): a title, a body, how urgent, a link that opens the thing, and actions to choose from. It reaches nobody else, so it needs no approval.",
  error: Failure,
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
  onBehalf: "sends_to_person",
});
