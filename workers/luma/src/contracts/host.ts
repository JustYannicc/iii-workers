// The host's side that Luma's own MCP server does not do, on Luma's official API. Everything else a
// host does (reading and changing events, guests, approvals, invitations, ticket types, coupons,
// messages to guests, contacts) is that server's, through iii's mcp-client: README, "Beside Luma's
// MCP server". Each takes `account`, the connect name of a Luma calendar.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, EventId, Failure, optional } from "./shapes.ts";

export const cancelEvent = defineFunction({
  description:
    "Cancels an event of the connected calendar for good: it is deleted and every guest is told. A paid event needs refund set to true or false. Luma's MCP server cannot do this.",
  error: Failure,
  id: "luma::events::cancel",
  input: Schema.Struct({
    account,
    event_id: EventId,
    refund: optional(
      Schema.Boolean,
      "Refund every paying guest. Required when the event sold tickets."
    ),
  }),
  output: Schema.Struct({
    canceled: Schema.Boolean,
    guest_count: Schema.Finite,
    was_paid: Schema.Boolean,
  }),
});

const People = Schema.Array(
  Schema.Struct({
    email: Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u)),
    name: Schema.optionalKey(Schema.String),
  })
).check(Schema.isMinLength(1));

export const addGuests = defineFunction({
  description:
    "Puts people straight on an event's guest list as Going (or pending or waitlist) with a free ticket, as a host does by hand, without an invitation to accept. It never charges them. Luma's MCP server invites people; it does not add them.",
  error: Failure,
  id: "luma::guests::add",
  input: Schema.Struct({
    account,
    event_id: EventId,
    guests: People,
    notify: optional(Schema.Boolean, "Email them; true unless given."),
    status: optional(
      Schema.Literals(["approved", "pending_approval", "waitlist"]),
      "Their status, approved unless given."
    ),
    ticket_type_id: optional(
      Schema.String,
      "Which ticket type they get (ttype-…); the default type unless given."
    ),
  }),
  output: Schema.Struct({ skipped: Schema.Array(Schema.String) }),
});
