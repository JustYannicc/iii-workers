// Senders: blocking one and unsubscribing from a list. Gmail's API has neither. Blocking is a
// filter that sends the sender's mail to Spam, which is what Gmail's own Block does to the
// person's eye, though it shows under Filters, not Blocked addresses. Unsubscribing uses the
// message's own List-Unsubscribe header.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { InvalidMessage, TooLarge } from "./compose-contracts.ts";
import { service } from "./service.ts";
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
  error: Failure,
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
    "Unblocks a sender: deletes the filters that send their mail to Spam. Mail already in Spam stays there.",
  error: Failure,
  id: "gmail::senders::unblock",
  input: Schema.Struct({ account, address: AddressInPath }),
  output: Schema.Struct({ removed: Schema.Int }),
});

export const unsubscribe = defineFunction({
  ...writes,
  description:
    "Unsubscribes from the mailing list a message came from, by its List-Unsubscribe header: by sending the unsubscribe email it names, or, when it names only a web link, by answering that link for the caller to open.",
  error: Schema.Union([Failure, InvalidMessage, TooLarge]),
  id: "gmail::messages::unsubscribe",
  input: Schema.Struct({ account, message_id: Id }),
  output: Schema.Struct({
    done: Schema.Boolean.annotate({
      description: "true when the unsubscribe email was sent.",
    }),
    method: Schema.Literals(["mailto", "https", "none"]),
    note: Schema.NullOr(Schema.String),
    one_click: Schema.Boolean.annotate({
      description:
        "The sender accepts a one-click unsubscribe (RFC 8058) at url.",
    }),
    url: Schema.NullOr(Schema.String),
  }),
});
