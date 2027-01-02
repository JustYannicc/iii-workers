// The account itself: travelcards on the SwissPass, the person's details, the people they travel
// with, their payment methods and their saved journeys.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { NeedsAnotherRoute, ReadFailure } from "./errors.ts";
import { account, Class, needs, WEB, When } from "./shared.ts";

export const Travelcard = Schema.Struct({
  product: Schema.String.annotate({
    description: "GA, Half Fare, a regional pass, …, as SBB names it.",
  }),
  kind: Schema.Literals([
    "contract",
    "renewal",
    "half_fare_plus",
    "staff",
  ]).annotate({
    description:
      "How SBB keeps it: contract runs under a contract, renewal is bought for a period, half_fare_plus is Half Fare PLUS credit, staff is a transport employee's. SBB does not say whether a card renews by itself.",
  }),
  class: Schema.NullOr(Class).annotate({
    description:
      "Null where SBB gives none, as it does for contract and half_fare_plus, and for a class this worker does not know.",
  }),
  from: Schema.NullOr(Schema.String).annotate({
    description: "Where a card for one route begins, else null.",
  }),
  to: Schema.NullOr(Schema.String).annotate({
    description: "Where a card for one route ends, else null.",
  }),
  state: Schema.NullOr(
    Schema.Literals([
      "active",
      "cancelled",
      "not_activated",
      "payment_pending",
      "unpaid",
    ])
  ).annotate({
    description:
      "What SBB says beside the dates: half_fare_plus has any of these, and a renewal is not_activated while it still has to be. Null where SBB says nothing more, which does not mean that the card is in order.",
  }),
  valid_from: Schema.NullOr(When),
  valid_until: Schema.NullOr(When).annotate({
    description:
      "The day it was cancelled to for a cancelled card, null when SBB does not give it.",
  }),
  zones: Schema.Array(Schema.String).annotate({
    description: "Such as ZVV 110, 121. Empty for a card without zones.",
  }),
});

export const listTravelcards = defineFunction({
  title: "List your travelcards",
  description:
    "The travelcards on the person's SwissPass as SBB's website lists them (GA, Half Fare, regional passes), and how long each is valid.",
  error: ReadFailure,
  id: "sbb::travelcards::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ travelcards: Schema.Array(Travelcard) }),
  readOnly: true,
});

export const getProfile = defineFunction({
  title: "Show your SBB profile",
  description:
    "The person's own details on their SBB account: name, customer number, postal address and language. Their birth date, email address, phone numbers and SwissPass card number are never asked for.",
  error: ReadFailure,
  id: "sbb::profile::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    name: Schema.NullOr(Schema.String),
    customer_number: Schema.NullOr(Schema.String).annotate({
      description:
        "The number SBB's profile page calls the customer number, not the number of the SwissPass card.",
    }),
    address: Schema.NullOr(Schema.String).annotate({
      description: "The postal address in one line, null when SBB has none.",
    }),
    language: Schema.NullOr(Schema.String).annotate({
      description: "The language SBB writes to them in, in SBB's own spelling.",
    }),
  }),
  readOnly: true,
});

export const listTravellers = defineFunction({
  title: "List travel companions",
  description:
    "The travel companions saved on the account (family, children), whom tickets can be bought for, with their travelcards. SBB gives them no id, and their birth dates are never asked for.",
  error: ReadFailure,
  id: "sbb::travellers::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    travellers: Schema.Array(
      Schema.Struct({
        name: Schema.NullOr(Schema.String),
        travelcards: Schema.Array(Schema.String).annotate({
          description: "By SBB's codes, such as GA2KL for a second-class GA.",
        }),
      })
    ),
  }),
  readOnly: true,
});

export const listPaymentMethods = defineFunction({
  title: "List payment methods",
  description:
    "How the account pays: saved cards (their brand and last digits only), TWINT, invoice and vouchers, and which one SBB uses unless told otherwise.",
  error: ReadFailure,
  id: "sbb::payment-methods::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    methods: Schema.Array(
      Schema.Struct({
        kind: Schema.Literals(["card", "voucher"]).annotate({
          description:
            "Which of the two lists SBB keeps it in: card holds every saved way to pay, TWINT and invoice too.",
        }),
        code: Schema.String.annotate({
          description: "SBB's code for it, such as VIS, MC or TWI.",
        }),
        label: Schema.String.annotate({
          description: "Such as Visa •••• 4242; never a full number.",
        }),
        default: Schema.Boolean,
        expires: Schema.NullOr(Schema.String).annotate({
          description:
            "The month a card runs out, such as 2028-06. Null where SBB gives none.",
        }),
      })
    ),
  }),
  readOnly: true,
});

export const listFavourites = defineFunction({
  title: "List your favourites (not offered)",
  ...needs({
    capability: "the person's saved journeys",
    does: "The journeys the person saved in the SBB app, which it keeps on the account.",
    id: "sbb::favourites::list",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    favourites: Schema.Array(
      Schema.Struct({
        from: Schema.String,
        to: Schema.String,
        via: Schema.Array(Schema.String),
      })
    ),
  }),
});
