// The account itself: travelcards on the SwissPass, the person's details, the people they travel
// with, their payment methods and their saved journeys.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { NeedsAnotherRoute } from "./errors.ts";
import { account, Class, Day, needs, WEB } from "./shared.ts";

export const Travelcard = Schema.Struct({
  product: Schema.String.annotate({
    description: "GA, Half Fare, a regional pass, …",
  }),
  class: Schema.NullOr(Class),
  valid_from: Day,
  valid_until: Day,
  renews: Schema.Boolean.annotate({
    description: "Whether it renews by itself.",
  }),
  zones: Schema.Array(Schema.String),
});

export const listTravelcards = defineFunction({
  ...needs({
    capability: "the person's travelcards",
    does: "The person's travelcards on their SwissPass (GA, Half Fare, regional passes) and how long each is valid.",
    id: "sbb::travelcards::list",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({ account }),
  output: Schema.Struct({ travelcards: Schema.Array(Travelcard) }),
});

export const getProfile = defineFunction({
  ...needs({
    capability: "the person's SBB profile",
    does: "The person's own details on their SBB account and SwissPass: name, SwissPass number, address and language.",
    id: "sbb::profile::get",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    name: Schema.String,
    swisspass: Schema.NullOr(Schema.String),
    address: Schema.NullOr(Schema.String),
    language: Schema.NullOr(Schema.String),
  }),
});

export const listTravellers = defineFunction({
  ...needs({
    capability: "the people the person travels with",
    does: "The travel companions saved on the account (family, children), whom tickets can be bought for, with their travelcards.",
    id: "sbb::travellers::list",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    travellers: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        travelcards: Schema.Array(Schema.String),
      })
    ),
  }),
});

export const listPaymentMethods = defineFunction({
  ...needs({
    capability: "the person's payment methods",
    does: "How the account pays: saved cards (their brand and last digits only), TWINT, invoice, and which is used for EasyRide.",
    id: "sbb::payment-methods::list",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    methods: Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        label: Schema.String.annotate({
          description: "Such as Visa •••• 4242; never a full number.",
        }),
        default: Schema.Boolean,
      })
    ),
  }),
});

export const listFavourites = defineFunction({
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
