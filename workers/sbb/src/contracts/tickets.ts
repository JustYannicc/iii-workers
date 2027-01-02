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
import { takesOnly } from "person-approval/line";

import {
  NeedsAnotherRoute,
  NoDocument,
  NotPossible,
  ReadFailure,
} from "./errors.ts";
import {
  account,
  Class,
  Day,
  Journey,
  Money,
  optional,
  needs,
  IMPOSSIBLE,
  WEB,
  When,
} from "./shared.ts";

export const Ticket = Schema.Struct({
  id: Schema.String.annotate({
    description:
      "SBB's id for the order. Give it to sbb::tickets::document when kind is order.",
  }),
  kind: Schema.Literals(["order", "subscription"]).annotate({
    description:
      "order: a ticket or pass that was bought, one entry for all tickets bought together. subscription: a travelcard running under a contract, which has no route, price or date of purchase here.",
  }),
  product: Schema.String.annotate({
    description:
      "Point-to-point ticket, Supersaver, Day Pass, …, as SBB names it.",
  }),
  class: Schema.NullOr(Class).annotate({
    description:
      "SBB gives it for subscriptions only, so null for an order, and for a class this worker does not know.",
  }),
  from: Schema.NullOr(Schema.String),
  to: Schema.NullOr(Schema.String),
  via: Schema.Array(Schema.String),
  valid_from: Schema.NullOr(When),
  valid_until: Schema.NullOr(When),
  unnamed_passengers: optional(
    Schema.Int.annotate({
      description: "Passengers SBB did not name, for an order.",
    })
  ),
  travellers: Schema.Array(Schema.String).annotate({
    description: "Those SBB names.",
  }),
  price: Schema.NullOr(
    Schema.Struct({ amount: Schema.Finite, currency: Schema.String })
  ).annotate({ description: "What the whole order cost." }),
  bought: Schema.NullOr(When),
  state: Schema.NullOr(
    Schema.Literals(["valid", "upcoming", "expired", "cancelled", "blocked"])
  ).annotate({
    description:
      "By its dates, with two exceptions. blocked: SBB blocked the travelcard and it cannot be used. cancelled: also an order that was refunded whole. Null when SBB leaves it open, for a running or coming contract that is not active (see contract_status), and for a ticket whose travel days have to be activated first (see travel_days). SBB does not say whether a ticket was used.",
  }),
  contract_status: Schema.NullOr(Schema.String).annotate({
    description:
      "A subscription's standing in SBB's own word, such as ACTIVE, CANCELLED or LOCKED. Null for an order.",
  }),
  travel_days: Schema.NullOr(
    Schema.Struct({
      left: Schema.NullOr(Schema.Int),
      total: Schema.NullOr(Schema.Int),
    })
  ).annotate({
    description:
      "For a ticket of several days that each have to be activated at SBB before use: how many are still to be activated, and how many it had, each null when SBB does not say. Null for any other ticket.",
  }),
  refunded: Schema.NullOr(Schema.Literals(["none", "part", "all"])).annotate({
    description:
      "How much of the order was refunded, null when SBB does not say.",
  }),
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

const RealDay = Day.check(
  Schema.makeFilter((day: string) => {
    const at = Date.parse(`${day}T00:00:00Z`);
    return !Number.isNaN(at) && new Date(at).toISOString().startsWith(day)
      ? true
      : "not a day of the calendar";
  })
);

export const listTickets = defineFunction({
  title: "List your tickets",
  description:
    "The tickets, passes and subscriptions the person bought, as SBB's website lists them, with journey, validity, price and state. searched_period gives the inclusive UTC bounds used, and unnamed_passengers counts missing names on each order.",
  error: ReadFailure,
  id: "sbb::tickets::list",
  input: Schema.Struct({
    account,
    from: optional(
      RealDay.annotate({
        description:
          "The first day of the period SBB is asked for. SBB does not say which of a ticket's dates it goes by. A year before today, or before an earlier to, when left out; SBB's own page goes no further back than a year ago.",
      })
    ),
    to: optional(
      RealDay.annotate({
        description:
          "The last day of that period. 90 days after today, or after a later from, when left out.",
      })
    ),
  }).check(
    Schema.makeFilter(({ from, to }) =>
      from !== undefined && to !== undefined && from > to
        ? "from is after to"
        : true
    )
  ),
  output: Schema.Struct({
    searched_period: Schema.Struct({ from: When, to: When }),
    tickets: Schema.Array(Ticket),
  }),
  readOnly: true,
});

export const ticketDocument = defineFunction({
  title: "Get a ticket as a PDF",
  description:
    "A bought ticket as the PDF SBB's website offers to print, or the purchase receipt of a travelcard. For a ticket whose travel days have to be activated first the PDF is only a sales receipt, given as kind receipt. A receipt for any other order is a link to another site that this worker does not follow (NoDocument).",
  error: Schema.Union([ReadFailure, NoDocument]),
  id: "sbb::tickets::document",
  input: Schema.Struct({
    account,
    id: Schema.NonEmptyString.annotate({
      description: "The id of an order from sbb::tickets::list.",
    }),
    kind: optional(
      Schema.Literals(["ticket", "receipt"]).annotate({
        description: "The ticket when left out.",
      })
    ),
  }),
  output: Schema.Struct({
    documents: Schema.Array(
      Schema.Struct({ base64: Schema.String, content_type: Schema.String })
    ).annotate({
      description:
        "The files of the order's tickets and reservations, or its receipts, usually one. A file that is only for what SBB marks as refunded, exchanged or the like, even in part, is left out. Insurance papers and the travel overview are not among them.",
    }),
  }),
  readOnly: true,
});

export const listOffers = defineFunction({
  title: "List offers for a trip (not offered)",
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
  title: "Price a ticket (not offered)",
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
        description: "Companions by name, as sbb::travellers::list has them.",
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
  title: "Buy a ticket (not offered)",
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
  input: takesOnly(Schema.Struct({ account, ...TicketQuote.fields })),
  output: Schema.Struct({ ticket: Ticket }),
  refuses: "This web operation is unavailable even after SBB sign-in",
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
  title: "Price a refund (not offered)",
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
  title: "Refund a ticket (not offered)",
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
  input: takesOnly(Schema.Struct({ account, ...RefundQuote.fields })),
  output: Schema.Struct({ refund: Money, fee: Money }),
  refuses: "This web operation is unavailable even after SBB sign-in",
});

const presentReason =
  "a ticket is shown at inspection by the traveller: their SwissPass card or the app's ticket on their phone, in front of the conductor. Get the ticket as a PDF with sbb::tickets::document, which is valid printed; a receipt is not.";
IMPOSSIBLE.set("sbb::tickets::present", {
  capability: "showing a ticket at inspection",
  reason: presentReason,
});

export const presentTicket = defineFunction({
  title: "Show a ticket on the train (not offered)",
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
