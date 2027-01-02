/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Getting somewhere: Routes, and Maps links that need no key.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { CannotCombine, NeedsAnotherRoute, TooManyTrips } from "./errors.ts";
import {
  account,
  Failure,
  language,
  Location,
  PlaceId,
  costs,
} from "./shared.ts";

const optional = Schema.optionalKey;

/** Where a route starts, ends or passes: an address, a place id, or a point. */
export const Waypoint = Schema.Union([
  Schema.Struct({ address: Schema.NonEmptyString }),
  Schema.Struct({ place_id: PlaceId }),
  Location,
]).annotate({
  description:
    "An address ({address}), a place id from a search ({place_id}), or a point ({latitude, longitude}).",
});
export type Waypoint = typeof Waypoint.Type;

export const TravelMode = Schema.Literals([
  "DRIVE",
  "WALK",
  "BICYCLE",
  "TRANSIT",
  "TWO_WHEELER",
]);
export type TravelMode = typeof TravelMode.Type;

const Transit = Schema.Struct({
  arrival_stop: optional(Schema.String),
  arrival_time: optional(Schema.String),
  departure_stop: optional(Schema.String),
  departure_time: optional(Schema.String),
  headsign: optional(
    Schema.String.annotate({ description: "Where it is going." })
  ),
  line: optional(Schema.String.annotate({ description: "Such as M1 or 31." })),
  stops: optional(Schema.Int),
});

const Step = Schema.Struct({
  distance_meters: Schema.Int,
  duration_seconds: Schema.Int,
  instruction: optional(Schema.String),
  maneuver: optional(Schema.String),
  transit: optional(
    Transit.annotate({
      description: "On a transit step: which line, from where to where.",
    })
  ),
});

const Price = Schema.Struct({ currency: Schema.String, price: Schema.Finite });

const Leg = Schema.Struct({
  distance_meters: Schema.Int,
  duration_seconds: Schema.Int,
  end: optional(Location),
  start: optional(Location),
  steps: Schema.Array(Step),
});

/** One way from origin to destination. */
export const Route = Schema.Struct({
  description: optional(
    Schema.String.annotate({ description: "Its name, such as A6." })
  ),
  distance_meters: Schema.Int,
  fare: optional(
    Price.annotate({ description: "The transit fare, where Google knows it." })
  ),
  labels: Schema.Array(Schema.String).annotate({
    description: "DEFAULT_ROUTE, DEFAULT_ROUTE_ALTERNATE or FUEL_EFFICIENT.",
  }),
  duration_seconds: Schema.Int.annotate({
    description:
      "How long it takes: with today's traffic when traffic was asked for, else as usual.",
  }),
  legs: Schema.Array(Leg).annotate({
    description:
      "One leg between each stop and the next. Their steps are empty unless steps was asked for.",
  }),
  polyline: optional(
    Schema.String.annotate({
      description: "The path as an encoded polyline, for drawing it.",
    })
  ),
  tolls: optional(
    Schema.Array(Price).annotate({
      description:
        "What the tolls on the way cost, one entry per currency, when tolls was asked for.",
    })
  ),
  warnings: Schema.Array(Schema.String),
});
export type Route = typeof Route.Type;

const mode = optional(
  TravelMode.annotate({
    description:
      "How to travel, DRIVE unless given. TWO_WHEELER is billed at Google's Enterprise rate.",
  })
);

const departureTime = optional(
  Schema.String.annotate({
    description:
      "When to leave, as an RFC 3339 time such as 2026-12-24T08:00:00Z. Now unless given. Only transit takes a time in the past.",
  })
);

const traffic = optional(
  Schema.Boolean.annotate({
    description:
      "Time a drive or motorbike ride with today's traffic, as Maps does, billed at Google's Pro rate. Ignored for other modes.",
  })
);

export const computeRoute = defineFunction({
  title: "Plan a route",
  description: `Plans a route between places by car, on foot, by bike, by public transport or by motorbike, with stops, things to avoid, a time to leave or arrive, and live traffic if wanted: distance, time, turn-by-turn steps, and a Google Maps link a person can open to follow or share it. ${costs("about $0.005 to $0.015")}`,
  error: Schema.Union([Failure, NeedsAnotherRoute, CannotCombine]),
  id: "google-maps::routes::compute",
  input: Schema.Struct({
    account,
    alternatives: optional(
      Schema.Boolean.annotate({
        description:
          "Also return up to two other routes where there are any. Google offers none for a route with stops in between.",
      })
    ),
    arrival_time: optional(
      Schema.String.annotate({
        description:
          "When to arrive, as an RFC 3339 time, not with departure_time. Google does it for transit only; for another mode the call fails with NeedsAnotherRoute.",
      })
    ),
    avoid: optional(
      Schema.Struct({
        ferries: optional(Schema.Boolean),
        highways: optional(Schema.Boolean),
        tolls: optional(Schema.Boolean),
      }).annotate({ description: "What to keep off, by car or motorbike." })
    ),
    departure_time: departureTime,
    destination: Waypoint,
    fuel_efficient: optional(
      Schema.Boolean.annotate({
        description:
          "Also return the most fuel-efficient route, labelled FUEL_EFFICIENT, timed with traffic and billed at Google's Pro rate. Google offers it by car or motorbike, without stops in between, and only in regions it covers (by motorbike, India and Indonesia); otherwise the call fails with CannotCombine or Google refuses it.",
      })
    ),
    language,
    mode,
    origin: Waypoint,
    steps: optional(
      Schema.Boolean.annotate({
        description:
          "Include turn-by-turn steps in each leg. Leave out unless someone will read them: a long route has hundreds, and google_maps_url gives a person the same directions.",
      })
    ),
    tolls: optional(
      Schema.Boolean.annotate({
        description:
          "Say what the tolls on the way cost, where Google knows, by car or motorbike. Billed at a higher rate.",
      })
    ),
    traffic,
    via: optional(
      Schema.Array(Waypoint).check(Schema.isMaxLength(10)).annotate({
        description:
          "Stops on the way, in order, at most 10. Transit routes take none.",
      })
    ),
  }),
  output: Schema.Struct({
    google_maps_url: Schema.String.annotate({
      description:
        "The same trip on Google Maps, for a person to open or share. It may choose a different route than the first one here.",
    }),
    routes: Schema.Array(Route),
  }),
  readOnly: true,
});

const Trip = Schema.Struct({
  destination: Schema.Int.annotate({
    description: "Which destination, counted from 0.",
  }),
  distance_meters: optional(Schema.Int),
  duration_seconds: optional(Schema.Int),
  error: optional(
    Schema.String.annotate({
      description:
        "Why Google could not work this trip out, such as an address it could not find.",
    })
  ),
  found: Schema.Boolean.annotate({
    description:
      "False when there is no way between the two, or error says why it could not be worked out.",
  }),
  origin: Schema.Int.annotate({ description: "Which origin, counted from 0." }),
});

export const routeMatrix = defineFunction({
  title: "Compare distances between places",
  description: `How far and how long from each of some places to each of others, to compare: which shop is closest, who lives nearest the meeting point. No paths or steps; google-maps::routes::compute has those. ${costs("about $0.005 for each trip (origins times destinations), $0.01 with traffic and $0.015 by motorbike, so $0.50 to $1.50 for 100")}`,
  error: Schema.Union([Failure, TooManyTrips]),
  id: "google-maps::routes::matrix",
  input: Schema.Struct({
    account,
    departure_time: departureTime,
    destinations: Schema.Array(Waypoint)
      .check(Schema.isMinLength(1), Schema.isMaxLength(25))
      .annotate({
        description:
          "Where to, at most 25. Origins times destinations is at most the matrixTripsMost setting, and by transit at most 100.",
      }),
    language,
    mode,
    origins: Schema.Array(Waypoint)
      .check(Schema.isMinLength(1), Schema.isMaxLength(10))
      .annotate({ description: "Where from, at most 10." }),
    traffic,
  }),
  output: Schema.Struct({ trips: Schema.Array(Trip) }),
  readOnly: true,
});

export const streetView = defineFunction({
  title: "Get a link to Street View",
  description:
    "A Google Maps link that opens Street View at a point, looking a given way: what a person sees standing there. It needs no key and makes no call.",
  error: Failure,
  id: "google-maps::street-view::link",
  input: Schema.Struct({
    ...Location.fields,
    heading: optional(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 360, minimum: 0 })
      ).annotate({
        description:
          "Which way to look, in degrees from north. Google picks unless given.",
      })
    ),
  }),
  output: Schema.Struct({ google_maps_url: Schema.String }),
  readOnly: true,
});
