/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Tickets: what the person bought, their own offers for a journey, buying, refunding, a ticket's
// PDF, and showing one at inspection.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
  QuoteRefused,
} from "person-approval/contract";

import { NeedsAnotherRoute, NotPossible } from "./errors.ts";
import {
  account,
  Class,
  Day,
  Iso,
  Journey,
  Money,
  optional,
  needs,
  IMPOSSIBLE,
  WEB,
} from "./shared.ts";

export const Ticket = Schema.Struct({
  id: Schema.String,
  product: Schema.String.annotate({
    description: "Point-to-point ticket, Supersaver, Day Pass, …",
  }),
  class: Class,
  from: Schema.NullOr(Schema.String),
  to: Schema.NullOr(Schema.String),
  via: Schema.Array(Schema.String),
  valid_from: Iso,
  valid_until: Iso,
  travellers: Schema.Array(Schema.String),
  price: Money,
  bought: Iso,
  state: Schema.Literals(["valid", "used", "expired", "refunded"]),
});

export const Offer = Schema.Struct({
  id: Schema.String.annotate({ description: "Give it to sbb::tickets::buy." }),
  product: Schema.String,
  class: Class,
  price: Money,
  conditions: Schema.String.annotate({
    description: "Refunds, train binding, validity.",
  }),
  bound_to_train: Schema.Boolean,
});

export const listTickets = defineFunction({
  ...needs({
    capability: "the tickets the person bought",
    does: "The tickets and passes the person bought, with journey, validity, price and state.",
    id: "sbb::tickets::list",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({ account, from: optional(Day), to: optional(Day) }),
  output: Schema.Struct({ tickets: Schema.Array(Ticket) }),
});

export const ticketDocument = defineFunction({
  ...needs({
    capability: "a ticket's or receipt's PDF",
    does: "A bought ticket as its PDF (valid printed), or its receipt for expenses.",
    id: "sbb::tickets::document",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({
    account,
    id: Schema.String,
    kind: optional(Schema.Literals(["ticket", "receipt"])),
  }),
  output: Schema.Struct({
    base64: Schema.String,
    content_type: Schema.String,
    filename: Schema.String,
  }),
});

export const listOffers = defineFunction({
  ...needs({
    capability: "the person's own offers for a journey",
    does: "What SBB sells the person for one journey, priced with their travelcards: point-to-point, Supersaver, day passes, upgrades. The public price is swiss-open-data::transit::fare.",
    id: "sbb::offers::list",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({ account, journey: Journey, class: optional(Class) }),
  output: Schema.Struct({ offers: Schema.Array(Offer) }),
});

/** Everything a ticket purchase commits to. A person approves exactly this. */
export const TicketQuote = Schema.Struct({
  quote: Schema.String.annotate({
    description: "From sbb::tickets::quote; good for one purchase.",
  }),
  journey: Journey,
  product: Schema.String,
  class: Class,
  travellers: Schema.Array(Schema.String).annotate({
    description:
      "Who the ticket is for, by name; the account holder unless companions were named.",
  }),
  total: Money.annotate({ description: "What will be charged." }),
});
export type TicketQuote = typeof TicketQuote.Type;

export const quoteTicket = defineFunction({
  ...needs({
    capability: "quoting a ticket",
    does: "Prices one offer for one journey, for the person or named companions, and returns a quote: exactly what will be bought and for how much. Changes nothing at SBB; pass the quote to sbb::tickets::buy.",
    id: "sbb::tickets::quote",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({
    account,
    journey: Journey,
    offer: Schema.String.annotate({
      description: "An offer id from sbb::offers::list.",
    }),
    travellers: optional(
      Schema.Array(Schema.String).annotate({
        description: "Companion ids from sbb::travellers::list.",
      })
    ),
  }),
  output: Schema.Struct({
    ...TicketQuote.fields,
    expires: Schema.String.annotate({
      description: "ISO 8601; the quote cannot be bought after.",
    }),
  }),
});

export const buyTicket = defineFunction({
  ...needs({
    capability: "buying a ticket",
    does: "Buys what a quote describes and charges the person's stored payment method. It spends money, so it buys only after the person approved exactly this call in approval-gate (NeedsPersonApproval otherwise), and only the quote offered for it, unused, unexpired and unchanged (QuoteRefused otherwise).",
    id: "sbb::tickets::buy",
    reads: false,
    route: WEB,
  }),
  approvalDescribe: describeId({ id: "sbb::tickets::buy" }),
  onBehalf: "spends",
  error: Schema.Union([NeedsAnotherRoute, NeedsPersonApproval, QuoteRefused]),
  input: Schema.Struct({ account, ...TicketQuote.fields }),
  output: Schema.Struct({ ticket: Ticket }),
  refuses:
    "Nothing serves this route yet: it needs the person's signed-in SBB session",
});

/** Everything a refund commits to. A person approves exactly this. */
export const RefundQuote = Schema.Struct({
  quote: Schema.String.annotate({
    description: "From sbb::refunds::quote; good for one refund.",
  }),
  ticket: Schema.String.annotate({
    description: "The ticket's id, as sbb::tickets::list gives it.",
  }),
  journey: Schema.NullOr(Journey),
  refund: Money.annotate({ description: "What SBB pays back." }),
  fee: Money.annotate({ description: "What SBB keeps." }),
});
export type RefundQuote = typeof RefundQuote.Type;

export const quoteRefund = defineFunction({
  ...needs({
    capability: "quoting a refund",
    does: "Says whether a ticket can be refunded and returns a quote: the ticket, what SBB pays back and what it keeps. Changes nothing at SBB; pass the quote to sbb::tickets::refund.",
    id: "sbb::refunds::quote",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({ account, ticket: Schema.String }),
  output: Schema.Struct({
    ...RefundQuote.fields,
    expires: Schema.String.annotate({
      description: "ISO 8601; the quote cannot be used after.",
    }),
  }),
});

export const refundTicket = defineFunction({
  ...needs({
    capability: "refunding a ticket",
    does: "Asks SBB to refund the ticket a quote describes, in the person's name. It runs only after the person approved exactly this call in approval-gate (NeedsPersonApproval otherwise), and only for the quote offered for it, unused, unexpired and unchanged (QuoteRefused otherwise).",
    id: "sbb::tickets::refund",
    reads: false,
    route: WEB,
  }),
  approvalDescribe: describeId({ id: "sbb::tickets::refund" }),
  onBehalf: "sends",
  error: Schema.Union([NeedsAnotherRoute, NeedsPersonApproval, QuoteRefused]),
  input: Schema.Struct({ account, ...RefundQuote.fields }),
  output: Schema.Struct({ refund: Money, fee: Money }),
  refuses:
    "Nothing serves this route yet: it needs the person's signed-in SBB session",
});

const presentReason =
  "a ticket is shown at inspection by the traveller: their SwissPass card or the app's ticket on their phone, in front of the conductor. Get the ticket as a PDF with sbb::tickets::document, which is valid printed.";
IMPOSSIBLE.set("sbb::tickets::present", {
  capability: "showing a ticket at inspection",
  reason: presentReason,
});

export const presentTicket = defineFunction({
  description: `Shows a ticket to the conductor. This cannot be done from outside the traveller's hands, so it always fails with NotPossible: ${presentReason}`,
  error: NotPossible,
  id: "sbb::tickets::present",
  input: Schema.Struct({ account, id: Schema.String }),
  output: Schema.Struct({ shown: Schema.Boolean }),
  readOnly: true,
});

/** What the person approving a ticket purchase reads; approval-gate calls it. Changes nothing. */
export const describeTicketPurchase = describeContract(buyTicket);
/** What the person approving a refund reads. */
export const describeRefund = describeContract(refundTicket);
