import { Id } from "connect/service";
// Senders: blocking one and unsubscribing from a list. Gmail's API has neither. Blocking is a
// filter that sends the sender's mail to Spam, which is what Gmail's own Block does to the
// person's eye, though it shows under Filters, not Blocked addresses. Unsubscribing uses the
// message's own List-Unsubscribe header.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ASKS, SendFailure, showsWhole, WriteFailure } from "./asks.ts";
import { InvalidMessage, MessageSent, TooLarge } from "./compose-contracts.ts";
import { Outcomes } from "./outcomes.ts";
import { service } from "./service.ts";
import { unsubscribeLine } from "./setting-lines.ts";
import { AddressInPath } from "./thin.ts";

const { account, Failure } = service;

const Blocked = Schema.Struct({
  address: Schema.String,
  filter_id: Schema.String,
  to: Schema.Literals(["spam", "trash"]).annotate({
    description:
      "Where the sender's mail goes: Spam, or the trash where Gmail refuses Spam in a filter.",
  }),
});

export const blockSender = defineFunction({
  ...writes,
  description:
    "Blocks a sender in a Gmail account: their mail from now on skips the inbox and goes to Spam, by a filter on their address; to the trash where Gmail refuses Spam in a filter (to says which).",
  error: WriteFailure,
  id: "gmail::senders::block",
  input: Schema.Struct({ account, address: AddressInPath }),
  output: Blocked,
});

export const listBlocked = defineFunction({
  ...reads,
  description: "Lists the senders blocked with gmail::senders::block.",
  error: Failure,
  id: "gmail::senders::blocked",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ blocked: Schema.Array(Blocked) }),
});

export const unblockSender = defineFunction({
  ...writes,
  description:
    "Unblocks a sender: deletes every filter that does nothing but send their mail to Spam or the bin, as gmail::senders::block makes them; before says which. Mail already in Spam or in the bin stays there.",
  error: WriteFailure,
  id: "gmail::senders::unblock",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account, address: AddressInPath }),
  output: Schema.Struct({
    before: Schema.Array(Blocked).annotate({
      description: "Every such filter there was, by its address.",
    }),
    not_changed: Outcomes.not_changed,
    removed: Schema.Array(Schema.String).annotate({
      description: "The filter_id of each that was deleted.",
    }),
    unknown: Outcomes.unknown,
  }),
});

const Unsubscribing = {
  body: Schema.String,
  from: Schema.NullOr(Schema.String).annotate({
    description: "The address the message is from; null when it names none.",
  }),
  subject: Schema.String,
  to: Schema.Array(Schema.String).annotate({
    description: "The addresses the list takes unsubscribes at.",
  }),
};

export const howToUnsubscribe = defineFunction({
  ...reads,
  description:
    "Reads how to leave the mailing list a message came from, by its List-Unsubscribe header: the mail to send, which gmail::messages::unsubscribe sends, or a link for the person to open. Sends nothing and opens nothing.",
  error: Failure,
  id: "gmail::messages::how-to-unsubscribe",
  input: Schema.Struct({ account, message_id: Id }),
  output: Schema.Struct({
    mail: Schema.NullOr(Schema.Struct(Unsubscribing)).annotate({
      description:
        "What gmail::messages::unsubscribe takes beside message_id; null when the message names no address.",
    }),
    one_click: Schema.Boolean.annotate({
      description:
        "The sender accepts a one-click unsubscribe (RFC 8058) at url.",
    }),
    url: Schema.NullOr(Schema.String),
  }),
});

const UNSUBSCRIBE = { id: "gmail::messages::unsubscribe" };
const UnsubscribeInput = Schema.Struct({
  ...Unsubscribing,
  account,
  message_id: Id,
});
export const unsubscribe = defineFunction({
  ...writes,
  ...UNSUBSCRIBE,
  approvalDescribe: describeId(UNSUBSCRIBE),
  description: `Unsubscribes from the mailing list a message came from, by sending the mail its List-Unsubscribe header names. Read it with gmail::messages::how-to-unsubscribe and give its mail with message_id: nothing is sent when the message says otherwise. A list that names only a web link is left by the person opening it. It is up to the sender to stop, which can take days, and it may be only one of their lists; Gmail's own Unsubscribe puts later mail from them in Spam, this does not. ${ASKS}`,
  error: Schema.Union([SendFailure, InvalidMessage, TooLarge]),
  input: UnsubscribeInput.check(showsWhole(unsubscribeLine)),
  onBehalf: "sends",
  output: MessageSent,
});
export const describeUnsubscribe = describeContract({
  ...unsubscribe,
  input: UnsubscribeInput,
});
