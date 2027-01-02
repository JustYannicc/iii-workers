import * as Schema from "effect/Schema";
import { defineWatch } from "iii-effect-adapters/watch-contract";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

const reasons = Schema.Literals([
  "invalid_date",
  "past_date",
  "return_before_departure",
  "setup",
  "unavailable",
  "unreadable",
]);
const advice: Record<typeof reasons.Type, string> = {
  invalid_date: "Use real calendar dates in YYYY-MM-DD format.",
  past_date: "Choose a departure today or later (UTC).",
  return_before_departure: "Choose a return on or after departure.",
  setup:
    "Add https://mcp.kiwi.com as kiwi in mcp-client and approve the server.",
  unavailable:
    "Kiwi.com refused the search or did not answer. Try again later.",
  unreadable:
    "Kiwi.com's answer was incomplete or in an unfamiliar format. Try a narrower search.",
};

export class FlightSearchFailed extends Schema.TaggedError<FlightSearchFailed>()(
  "FlightSearchFailed",
  {
    reason: reasons,
  }
) {
  override get message() {
    return advice[this.reason];
  }
}

export const Currency = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/u));
export const Airport = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/u));
// A search goes out without asking anybody, so a place takes what a name needs and no other text.
const Place = Schema.String.check(
  Schema.isPattern(/^\p{L}[\p{L}\p{M} .'’-]*$/u),
  Schema.isTrimmed(),
  Schema.isMaxLength(60)
).annotate({
  description:
    "IATA code, city or airport name: letters, spaces, hyphens, dots and apostrophes, at most 60 characters.",
});
const Cabin = Schema.Literals([
  "economy",
  "premium economy",
  "business",
  "first",
]);
export type CabinClass = typeof Cabin.Type;
const Trip = Schema.Struct({
  from: Place,
  to: Place,
  departs: Schema.String.annotate({
    description: "Departure date (YYYY-MM-DD).",
  }),
  returns: Schema.optionalKey(
    Schema.String.annotate({
      description: "Return date (YYYY-MM-DD). Omit for one way.",
    })
  ),
  adults: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 })).annotate({
      description: "Number of adults, default 1.",
    })
  ),
  maxStops: Schema.optionalKey(
    Schema.Natural.annotate({
      description: "Per direction. Zero means nonstop, omitted means any.",
    })
  ),
  cabin: Schema.optionalKey(
    Cabin.annotate({ description: "Defaults to economy." })
  ),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })).annotate({
      description: "How many offers to show, default 10.",
    })
  ),
  currency: Schema.optionalKey(
    Currency.annotate({
      description: "Three-letter currency code to use for this search.",
    })
  ),
});
export type SearchInput = typeof Trip.Type;

const Segment = Schema.Struct({
  from: Airport,
  to: Airport,
  carrier: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{2,3}$/u)),
  carrierName: Schema.String.check(
    Schema.isPattern(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’().,+/-]{0,79}$/u)
  ),
  flightNumber: Schema.String.check(
    Schema.isPattern(/^[A-Z0-9]{2,3} ?\d{1,5}[A-Z]?$/u),
    Schema.isMaxLength(10)
  ),
});
export const Direction = Schema.Struct({
  from: Airport,
  to: Airport,
  departureTime: Schema.String.annotate({
    description: "Local time at the departure airport.",
  }),
  arrivalTime: Schema.String.annotate({
    description: "Local time at the arrival airport.",
  }),
  durationSeconds: Schema.Int.check(Schema.isGreaterThan(0)),
  stops: Schema.Natural,
  segments: Schema.NonEmptyArray(Segment),
});

export const Offer = Schema.Struct({
  price: Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
    description:
      "For all travelers together. Often without a cabin bag, and this answer does not say which bags are included: check the offer's page on Kiwi.com.",
  }),
  currency: Currency,
  outbound: Direction,
  inbound: Schema.optionalKey(Direction),
  bookingUrl: Schema.String,
  ticketWarning: Schema.optionalKey(
    Schema.Literal("Flights on different airlines may be separate tickets.")
  ),
});

export const search = defineFunction({
  id: "flights::offers::search",
  title: "Find flights",
  description:
    "Find one-way or return flights, cheapest first. A low price often includes no cabin bag. Kiwi.com prices can differ from Google's or the airline's. Flights on different airlines may be separate tickets.",
  readOnly: true,
  input: Trip,
  error: FlightSearchFailed,
  output: Schema.Struct({
    offers: Schema.Array(Offer),
    googleFlightsUrl: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For a person to open. The format is undocumented and may open without the trip filled in, so ask them to check the dates there.",
      })
    ),
    source: Schema.Literal("Kiwi.com"),
    askedAt: Schema.String.annotate({
      description: "When the search started, in UTC.",
    }),
    total: Schema.Natural.annotate({
      description: "How many itineraries Kiwi.com returned.",
    }),
    omitted: Schema.Boolean.annotate({
      description: "Some offers could not be read or exceeded the limit.",
    }),
    unreadable: Schema.Natural.annotate({
      description: "How many itineraries could not be read.",
    }),
    limited: Schema.Natural.annotate({
      description: "How many readable offers were left out by the limit.",
    }),
    notices: Schema.Array(Schema.String),
  }),
});

const day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));
const route = {
  from: Airport,
  to: Airport,
  departs: day,
  returns: Schema.optionalKey(day),
};
const under = Schema.Int.check(Schema.isGreaterThan(0)).annotate({
  description: "Strict upper limit for all travelers together, a whole number.",
});
export const PriceTrip = Schema.Struct({
  ...route,
  adults: Trip.fields.adults,
  cabin: Trip.fields.cabin,
  currency: Trip.fields.currency,
  maxStops: Trip.fields.maxStops,
  under,
});
export type WatchedTrip = typeof PriceTrip.Type;
const Times = Schema.Struct({
  departureTime: Direction.fields.departureTime,
  arrivalTime: Direction.fields.arrivalTime,
  airlines: Schema.Array(
    Schema.Struct({
      carrier: Segment.fields.carrier,
      carrierName: Segment.fields.carrierName,
    })
  ),
});
export const Fare = Schema.Struct({
  askedAt: Schema.String,
  price: Offer.fields.price,
  bookingUrl: Offer.fields.bookingUrl,
  outbound: Times,
  inbound: Schema.optionalKey(Times),
});
const visible = Schema.Struct({ travelDay: Schema.Boolean });
const snapshot = Schema.Struct({
  ...visible.fields,
  ...route,
  under,
  currency: Currency,
  askedAt: Schema.NullOr(Schema.String).annotate({
    description:
      "When Kiwi was last asked, in UTC. Null if the travel day has already begun at the start.",
  }),
  hasPrice: Schema.Boolean.annotate({
    description: "Whether that search found a readable price.",
  }),
  last: Schema.optionalKey(
    Schema.Struct({
      ...Fare.fields,
      isUnder: Schema.Boolean,
    }).annotate({
      description:
        "Last readable offer, with its own search time even when a later search found none.",
    })
  ),
});
export type PriceSnapshot = typeof snapshot.Type;

const options = {
  called: "a flight fare",
  doneWhen: "the departure day at 00:00 UTC or later",
  kinds: "under_the_limit and, at the end, travel_day",
  prefix: "flights::prices",
  readWith: "flights::prices::watch-status",
  takesOnly,
  thing: PriceTrip,
};
const prices = defineWatch({ ...options, snapshot });
// The adapter writes and sends owed events through onEvent's codec. Only the
// travel day flag belongs there. The trip and offer are for watch-status.
export const priceNews = defineWatch({ ...options, snapshot: visible }).onEvent;
export const watchPrice = {
  ...prices.watch,
  description: `${prices.watch.description} Use three capital letters per airport. Prices are checked once or twice a day, so a short drop can be missed. The watch stops after eight checks in a row that Kiwi.com refused or that failed, other than by a timeout. Start the watch again after at most 30 days to follow it longer.`,
};
export const {
  unwatch: unwatchPrice,
  watchLook: lookAtPrices,
  watchStatus: priceWatchStatus,
} = prices;
export const priceWatch = { ...prices, onEvent: priceNews, watch: watchPrice };
