// The host's side that Luma's own MCP server does not do, on Luma's official API. Everything else a
// host does (reading and changing events, guests, approvals, invitations, ticket types, coupons,
// messages to guests, contacts) is that server's, through iii's mcp-client: README, "Beside Luma's
// MCP server". Each takes `account`, the connect name of a Luma calendar.
//
// Both run only on the person's approval of exactly the call. An id says nothing to a person, so a
// call carries the event's name and start as well, and nothing is sent when Luma has them otherwise.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { asked, askedWithTotals } from "person-approval/line";

import { addGuestsLine, cancelLine } from "../host-lines.ts";
import { account, EventId, Failure, Instant, optional } from "./shapes.ts";

/** What the person approved is not what Luma has now, so nothing was sent. */
export class EventChanged extends Schema.TaggedError<EventChanged>()(
  "EventChanged",
  {
    event_id: Schema.String,
    fields: Schema.Array(
      Schema.Literals([
        "event_name",
        "guest_count",
        "paid",
        "start_at",
        "ticket_type",
      ])
    ).annotate({ description: "What Luma has otherwise than the call says." }),
  }
) {
  override get message() {
    return `Nothing was changed: Luma has another ${this.fields.join(", ")} for ${this.event_id} than the call says. Read it again and ask with what it says now.`;
  }
}

const Asked = Schema.Union([
  ...Failure.members,
  EventChanged,
  NeedsPersonApproval,
]);

const theEvent = {
  event_id: EventId,
  event_name: Schema.NonEmptyString.annotate({
    description: "The event's name, as Luma has it now.",
  }),
  start_at: Instant.annotate({
    description: "When it starts, as Luma has it now.",
  }),
};
const cancelling = {
  ...theEvent,
  guest_count: Schema.Int.annotate({
    description: "How many guests are going.",
  }),
  paid: Schema.Boolean.annotate({ description: "Whether any guest paid." }),
};

export const previewCancel = defineFunction({
  title: "Preview cancelling an event",
  description:
    "What cancelling an event of the connected calendar would do, changing nothing: its name, start, how many guests are going and whether any paid. luma::events::cancel takes exactly these.",
  error: Failure,
  id: "luma::events::cancel::preview",
  input: Schema.Struct({ account, event_id: EventId }),
  output: Schema.Struct(cancelling),
  readOnly: true,
});

/** The input of luma::events::cancel, and the line the person reads. */
export const cancellation = asked(
  Schema.Struct({
    account,
    ...cancelling,
    refund: optional(
      Schema.Boolean,
      "Refund every guest who paid by card. Required when any guest paid, refused otherwise."
    ),
  }),
  cancelLine,
  ({ paid, refund }) => {
    if (paid === (refund !== undefined)) {
      return;
    }
    return paid
      ? "guests paid: say refund true or false"
      : "nobody paid: leave refund out";
  }
);

export const cancelEvent = defineFunction({
  title: "Cancel an event",
  approvalDescribe: describeId({ id: "luma::events::cancel" }),
  description:
    "Cancels an event of the connected calendar for good: it is deleted, and nothing brings it back. Luma tells its guests, after the event's end only those it refunds. A refund goes back to those who paid by card: crypto the host refunds by hand, outside of Luma, and the card's and Luma's fees stay with the host. Pass what luma::events::cancel::preview answers, and refund (true or false) when any guest paid. It runs only on the person's approval of exactly this call (NeedsPersonApproval otherwise), and does nothing when Luma has the event otherwise (EventChanged). Luma's MCP server cancels only an event without guests.",
  error: Asked,
  id: "luma::events::cancel",
  onBehalf: "sends",
  input: cancellation.input,
  output: Schema.Struct({
    canceled: Schema.Boolean,
    guest_count: Schema.Finite,
    was_paid: Schema.Boolean,
  }),
});
export const describeCancelEvent = describeContract({
  ...cancelEvent,
  input: cancellation.described,
});

const People = Schema.Array(
  Schema.Struct({
    email: Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u)),
    name: Schema.optionalKey(Schema.String),
  })
).check(Schema.isMinLength(1));

/** The input of luma::guests::add, and the line the person reads. */
export const addition = askedWithTotals(
  Schema.Struct({
    account,
    ...theEvent,
    guests: People,
    notify: optional(Schema.Boolean, "Email them; true unless given."),
    status: optional(
      Schema.Literals(["approved", "pending_approval", "waitlist"]),
      "Their status, approved unless given."
    ),
    ticket_type: optional(
      Schema.Struct({ id: Schema.String, name: Schema.String }),
      "Which ticket type they get, by its id (ttype-…) and name; the default type unless given."
    ),
  }),
  addGuestsLine,
  undefined,
  "the names of the event or the ticket are too long for one line: let them add the guests on Luma themselves"
);

export const addGuests = defineFunction({
  title: "Add guests to an event",
  approvalDescribe: describeId({ id: "luma::guests::add" }),
  description:
    "Puts people straight on an event's guest list as Going (or pending or waitlist) with a free ticket, as a host does by hand, without an invitation to accept. It never charges them. Each of them uses one of the calendar's weekly sends, also when Luma sends them nothing. It runs only on the person's approval of exactly this call (NeedsPersonApproval otherwise). However many people it names, they are shown the whole call before they allow it. Luma's MCP server invites people; it does not add them.",
  error: Asked,
  id: "luma::guests::add",
  onBehalf: "sends",
  input: addition.input,
  output: Schema.Struct({ skipped: Schema.Array(Schema.String) }),
});
export const describeAddGuests = describeContract({
  ...addGuests,
  input: addition.described,
});
