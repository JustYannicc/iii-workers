/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the person's pages on luma.com say, read without changing anything: what an event offers
// before registering, their own registration, their invitations. Through web-sessions, as the
// person (or as a visitor, for a registration form with no sign-in named).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { PageFailure, web } from "./routes.ts";
import { EventId } from "./shapes.ts";

export const registrationForm = defineFunction({
  title: "See what registering asks for",
  description:
    "What registering for an event offers, as its page shows it: the event's name, the button that starts registering (Register, Get Ticket, Request to Join, Join Waitlist), and each ticket type with its price and whether it can be chosen. Needs no sign-in. The host's questions show only once registering starts; answer them by their label in luma::prepare.",
  error: PageFailure,
  id: "luma::registration::form",
  input: Schema.Struct({ account: web, event_id: EventId }),
  output: Schema.Struct({
    action: Schema.String,
    event: Schema.String,
    ticket_types: Schema.Array(
      Schema.Struct({
        available: Schema.Boolean,
        name: Schema.String,
        price: Schema.NullOr(Schema.String).annotate({
          description:
            "As the page writes it, such as CHF 39; null when it shows none.",
        }),
      })
    ),
    unreadable_ticket_types: Schema.Int.annotate({
      description:
        "How many ticket types had no readable name. If any, tell the person the list is incomplete, even when it is empty.",
    }),
  }),
  readOnly: true,
});

export const myTicket = defineFunction({
  title: "Show your ticket",
  description:
    "The person's registration for an event, as its page shows them: what it says about it (going, pending approval, on the waitlist) and where the ticket is shown. The QR code and ticket key are an entry pass, so they never come back: the person shows them from Luma's own app or that page.",
  error: PageFailure,
  id: "luma::tickets::mine",
  input: Schema.Struct({ account: web, event_id: EventId }),
  output: Schema.Struct({
    event_id: Schema.String,
    shown_at: Schema.String,
    status: Schema.NullOr(Schema.String).annotate({
      description:
        "What the page says about the registration; null when it shows none.",
    }),
  }),
  readOnly: true,
});

export const invitations = defineFunction({
  title: "List your invitations",
  description:
    "Events the person is invited to, as their Luma home page lists them, with a link to each. An empty list means the invitation section was present and empty. UnexpectedPage means the list could not be identified or read.",
  error: PageFailure,
  id: "luma::invitations::list",
  input: Schema.Struct({ account: web }),
  output: Schema.Struct({
    invitations: Schema.Array(
      Schema.Struct({ name: Schema.String, url: Schema.NullOr(Schema.String) })
    ),
  }),
  readOnly: true,
});
