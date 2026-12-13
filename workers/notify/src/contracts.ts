// What the worker offers: one way to tell the person something, whatever calls it (the rules'
// inbox, an approval waiting, an automation). Today it arrives as a message in a chat the person
// already reads, their own; a device that can show it more directly can take its place without
// any caller changing. Callers import this file (`import { notify } from "notify/contracts"`).
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { WriteFailure as MessagesFailure } from "messages/contracts";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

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

/** Nowhere to tell the person, the person's approval missing, or what messages fails with. */
export const Failure = Schema.Union([
  NowhereToTell,
  NeedsPersonApproval,
  MessagesFailure,
  CallFailed,
]);

const said = (description: string) => Schema.String.annotate({ description });

const NOTIFY = "notify::send";

/**
 * Tells the person something through messages::notes::send, their own chat. It is marked sends
 * and asks the person first, as messages::notes::send does, until the check takes that chat as the
 * person themselves (sends_to_person); so today no worker or schedule sends through it unattended.
 */
export const notify = defineFunction({
  approvalDescribe: describeId({ id: NOTIFY }),
  description:
    "Tells the person something, in their own chat (messages::notes::send): a title, a body, how urgent, a link that opens the thing, and actions to choose from. It asks the person first today, as messages::notes::send does.",
  error: Failure,
  id: NOTIFY,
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
  onBehalf: "sends",
});

/** What the person approving a notification reads; approval-gate calls it. It changes nothing. */
export const describeNotify = describeContract(notify);
