// The events of the person's account, with what each carries. Nothing in this worker raises them
// without a signed-in SBB session.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Travelcard } from "./account.ts";
import { Day, Journey } from "./shared.ts";
import { Ticket } from "./tickets.ts";

export const onTicketBought = defineFunction({
  description:
    "Raised once for each ticket bought on the account, here or in the SBB app. Observe it to file a receipt or plan around the journey.",
  id: "sbb::on-ticket-bought",
  input: Ticket,
  output: Ticket,
  private: true,
});

export const TravelcardExpiring = Schema.Struct({
  travelcard: Travelcard,
  days_left: Schema.Int,
  until: Day,
});

export const onTravelcardExpiring = defineFunction({
  description:
    "Raised when a travelcard that does not renew by itself is 30, 7 and 1 days from running out. Observe it with a filter on input.days_left.",
  id: "sbb::on-travelcard-expiring",
  input: TravelcardExpiring,
  output: TravelcardExpiring,
  private: true,
});

export const JourneyDisrupted = Schema.Struct({
  ticket: Schema.String.annotate({ description: "The ticket's id." }),
  journey: Journey,
  disruption: Schema.Struct({
    title: Schema.String,
    description: Schema.String,
    lines: Schema.Array(Schema.String),
  }),
});

export const onJourneyDisrupted = defineFunction({
  description:
    "Raised when a disruption in SBB's information names a line of a journey the person holds a ticket for, as the app's journey alerts do. It joins the account's tickets with swiss-open-data::on-disruption.",
  id: "sbb::on-journey-disrupted",
  input: JourneyDisrupted,
  output: JourneyDisrupted,
  private: true,
});
