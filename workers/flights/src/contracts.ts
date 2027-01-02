import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

const reasons = Schema.Literals([
  "invalid_date",
  "past_date",
  "return_before_departure",
  "setup",
  "changed",
  "unavailable",
  "unreadable",
]);
const advice: Record<typeof reasons.Type, string> = {
  invalid_date: "Use real calendar dates in YYYY-MM-DD format.",
  past_date: "Choose a departure today or later (UTC).",
  return_before_departure: "Choose a return on or after departure.",
  setup:
    "Add https://mcp.kiwi.com as kiwi in mcp-client and approve the server.",
  changed:
    "Kiwi.com's tools are not the ones that were read, so nothing was sent. Someone has to read them again and renew FLIGHTS_KIWI_TOOLS_SHA256.",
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
  // The one text of Kiwi's in an answer: long enough for an airline, too short for much else.
  carrierName: Schema.String.check(
    Schema.isPattern(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’().,+/-]{0,39}$/u)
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

export const kiwiTools = defineFunction({
  id: "flights::kiwi::tools",
  title: "Compare Kiwi's tools",
  description:
    "Say whether Kiwi.com's tools, as iii shows them, are the ones that were read. The answer holds none of their text.",
  readOnly: true,
  input: Schema.Struct({}),
  error: FlightSearchFailed,
  output: Schema.Struct({
    state: Schema.Literals([
      "as_read",
      "changed",
      "missing",
      "not_compared",
    ]).annotate({
      description:
        "`missing`: iii shows none of them. `not_compared`: no checksum is set.",
    }),
    sha256: Schema.optionalKey(
      Schema.String.annotate({
        description: "The checksum of what iii shows now.",
      })
    ),
    tools: Schema.Natural.annotate({
      description: "How many functions iii shows for the server.",
    }),
  }),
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
