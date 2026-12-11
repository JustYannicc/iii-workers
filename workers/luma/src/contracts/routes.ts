/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; the failures live beside the contracts that raise them. */
// What a person does in Luma's own app that neither Luma's API nor its MCP server offers: the
// guest's own actions (registering, paying, cancelling, their ticket, following a calendar,
// invitations) and the host's check-in. Each has its contract now, so an agent that reaches for one
// learns why and what route is planned; until that route lands each fails with NeedsAnotherRoute
// and sends nothing. Then come the few things only the person does: NotPossible.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  CalendarId,
  EventId,
  Failure,
  GuestRef,
  Money,
  optional,
} from "./shapes.ts";

/** Not offered yet: the reason, and the route planned for it. */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { capability: Schema.String, reason: Schema.String, route: Schema.String }
) {
  override get message() {
    return `${this.capability}: ${this.reason} Planned route: ${this.route}`;
  }
}

/** Only the person does this, on Luma's own pages. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  { capability: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.capability} cannot be done for an agent: ${this.reason}`;
  }
}

const refusing = (description: string) => ({
  description: `${description} Not offered yet: fails with NeedsAnotherRoute, which names the planned route.`,
  error: Schema.Union([Failure, NeedsAnotherRoute]),
});

/** The person's Luma sign-in on luma.com, which the web-sessions route will hold through connect. */
const web = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Which Luma sign-in to act as, such as personal. Leave out for the default.",
  })
);

const Answers = Schema.Array(
  Schema.Struct({
    question_id: Schema.String,
    value: Schema.Union([
      Schema.String,
      Schema.Boolean,
      Schema.Array(Schema.String),
    ]),
  })
).annotate({
  description:
    "Answers to the host's questions, from luma::registration::form.",
});

const RegistrationState = Schema.Struct({
  event_id: Schema.String,
  status: Schema.Literals([
    "approved",
    "pending_approval",
    "waitlist",
    "declined",
    "invited",
  ]),
});

export const registrationForm = defineFunction({
  ...refusing(
    "What registering for an event asks: its ticket types with prices, and the host's questions with their options."
  ),
  id: "luma::registration::form",
  input: Schema.Struct({ account: web, event_id: EventId }),
  output: Schema.Struct({
    questions: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
        options: Schema.Array(Schema.String),
        question_type: Schema.String,
        required: Schema.Boolean,
      })
    ),
    ticket_types: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        price: Schema.NullOr(Money),
      })
    ),
  }),
  readOnly: true,
});

export const register = defineFunction({
  ...refusing(
    "Registers the person for a free event, answering the host's questions. The host sees the registration; the answer says going, pending approval or waitlist."
  ),
  id: "luma::registration::register",
  input: Schema.Struct({
    account: web,
    answers: Schema.optionalKey(Answers),
    event_id: EventId,
    ticket_type_id: optional(
      Schema.String,
      "Which free ticket; the only one unless given."
    ),
  }),
  output: RegistrationState,
});

/** Everything a purchase commits to. A person approves exactly this. */
export const Quote = Schema.Struct({
  answers: Schema.optionalKey(Answers),
  event_id: EventId,
  event_name: Schema.String.annotate({
    description: "The event, as Luma names it.",
  }),
  quantity: Schema.Int.check(Schema.isBetween({ maximum: 10, minimum: 1 })),
  quote: Schema.String.annotate({
    description: "From luma::registration::quote; good for one purchase.",
  }),
  start_at: Schema.String,
  ticket_type: Schema.Struct({ id: Schema.String, name: Schema.String }),
  total: Money.annotate({
    description: "What will be charged, fees included.",
  }),
  unit_price: Money.annotate({ description: "One ticket's price." }),
});
export type Quote = typeof Quote.Type;

export class Changed extends Schema.TaggedError<Changed>()("Changed", {
  detail: Schema.String,
  what: Schema.Array(
    Schema.Literals(["event", "ticket", "price", "total", "answers"])
  ),
}) {
  override get message() {
    return `Not bought: ${this.what.join(", ")} changed since the quote (${this.detail}). Ask for a new quote.`;
  }
}

export class QuoteGone extends Schema.TaggedError<QuoteGone>()("QuoteGone", {
  quote: Schema.String,
  why: Schema.Literals(["unknown", "used", "expired"]),
}) {
  override get message() {
    return `Quote ${this.quote} is ${this.why}: ask for a new one.`;
  }
}

export class NotThroughApproval extends Schema.TaggedError<NotThroughApproval>()(
  "NotThroughApproval",
  { quote: Schema.String }
) {
  override get message() {
    return `No person allowed buying quote ${this.quote}. A ticket is bought only on a person's recorded "allow" for that very call and quote in iii's approval-gate; a call the gate only holds, an allow rule, an "approve always" grant, a session in full mode or a direct call does not count. Stock approval-gate records no decision yet, so every purchase is refused for now.`;
  }
}

export const quote = defineFunction({
  ...refusing(
    "Prices a ticket to a paid event, as Luma's checkout shows it, and returns a quote: the event, the ticket type, how many, each one's price and the total. Changes nothing; pass the quote to luma::registration::buy."
  ),
  id: "luma::registration::quote",
  input: Schema.Struct({
    account: web,
    answers: Schema.optionalKey(Answers),
    event_id: EventId,
    quantity: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 10, minimum: 1 })),
      "How many tickets; 1 unless given."
    ),
    ticket_type_id: Schema.String.annotate({
      description: "Which ticket, from luma::registration::form.",
    }),
  }),
  output: Schema.Struct({
    ...Quote.fields,
    expires: Schema.String.annotate({
      description: "ISO 8601; the quote cannot be bought after.",
    }),
  }),
  readOnly: true,
});

export const buy = defineFunction({
  description:
    "Buys what a quote describes and registers the person: spends their money in Luma's checkout. Takes the quote as its whole input, so the approval a person sees shows the event, the ticket, the price and the total; buys only on a person's recorded allow of this very call in approval-gate, never on a hold, an allow rule, an approve-always grant or full mode (NotThroughApproval otherwise), and refuses with Changed when the price or anything else moved since the quote. Stock approval-gate records no decision yet, so every call is refused with NotThroughApproval; one that passes still fails with NeedsAnotherRoute until Luma's checkout page is reachable.",
  error: Schema.Union([
    Failure,
    NeedsAnotherRoute,
    Changed,
    QuoteGone,
    NotThroughApproval,
  ]),
  id: "luma::registration::buy",
  input: Schema.Struct({ account: web, ...Quote.fields }),
  output: Schema.Struct({
    ...RegistrationState.fields,
    paid: Money,
  }),
});

export const cancelRegistration = defineFunction({
  ...refusing(
    "Cancels the person's registration for an event (Not going). Refunds are the host's to give."
  ),
  id: "luma::registration::cancel",
  input: Schema.Struct({ account: web, event_id: EventId }),
  output: Schema.Struct({ canceled: Schema.Boolean, event_id: Schema.String }),
});

export const myTicket = defineFunction({
  ...refusing(
    "The person's ticket to an event they registered for: its status, its name, whether they are checked in, and where they show it. The QR code and ticket key are an entry pass, so they never come back: the person shows them from Luma's own app or the page named."
  ),
  id: "luma::tickets::mine",
  input: Schema.Struct({ account: web, event_id: EventId }),
  output: Schema.Struct({
    ...RegistrationState.fields,
    checked_in: Schema.Boolean,
    shown_at: Schema.String.annotate({
      description:
        "The event's page on luma.com, where the person, signed in, shows the ticket.",
    }),
    ticket_name: Schema.NullOr(Schema.String),
  }),
  readOnly: true,
});

export const follow = defineFunction({
  ...refusing(
    "Subscribes the person to a Luma calendar, so Luma emails them its new events. To be told through iii instead, luma::watch::add needs no subscription."
  ),
  id: "luma::calendars::follow",
  input: Schema.Struct({ account: web, calendar_id: CalendarId }),
  output: Schema.Struct({
    calendar_id: Schema.String,
    following: Schema.Boolean,
  }),
});

export const unfollow = defineFunction({
  ...refusing("Unsubscribes the person from a Luma calendar."),
  id: "luma::calendars::unfollow",
  input: Schema.Struct({ account: web, calendar_id: CalendarId }),
  output: Schema.Struct({
    calendar_id: Schema.String,
    following: Schema.Boolean,
  }),
});

export const invitations = defineFunction({
  ...refusing(
    "Events the person is invited to and has not answered; register or ignore each."
  ),
  id: "luma::invitations::list",
  input: Schema.Struct({ account: web }),
  output: Schema.Struct({
    invitations: Schema.Array(
      Schema.Struct({
        event_id: Schema.String,
        invited_at: Schema.NullOr(Schema.String),
        name: Schema.String,
        start_at: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

export const checkIn = defineFunction({
  ...refusing(
    "Checks a guest in at a hosted event, as Luma's check-in page does when their QR code is scanned. Luma's MCP server shows the guest first, and whether they are already checked in."
  ),
  id: "luma::guests::check-in",
  input: Schema.Struct({ account: web, event_id: EventId, guest: GuestRef }),
  output: Schema.Struct({ checked_in_at: Schema.String, guest: Schema.String }),
});

export const accountSettings = defineFunction({
  description:
    "Changes the Luma account itself: its email, how it signs in, or deleting it. An agent never does this, so it always fails with NotPossible.",
  error: Schema.Union([Failure, NotPossible]),
  id: "luma::account::change",
  input: Schema.Struct({
    account: web,
    what: Schema.Literals(["email", "sign-in", "delete"]),
  }),
  output: Schema.Struct({ done: Schema.Boolean }),
});
