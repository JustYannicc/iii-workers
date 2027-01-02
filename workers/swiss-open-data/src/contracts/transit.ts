/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Public transport across Switzerland, every operator: stops, departure boards, journeys from A to
// B with real-time changes, one trip's stops, a journey's fare, and disruptions. Read from
// transport.opendata.ch (the national timetable and real-time feeds of opentransportdata.swiss)
// and SBB's rail traffic information.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { NotFound, SourceFailure } from "./errors.ts";
import { limit, optional, Point } from "./shared.ts";

const Iso = Schema.String.annotate({
  description: "A time with its offset, such as 2026-12-11T08:32:00+01:00.",
});

export const LocalTime = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u)
).annotate({
  description:
    "A Swiss local time, YYYY-MM-DDThh:mm, such as 2026-12-11T08:30. Now unless given.",
});

export const Mode = Schema.Literals([
  "train",
  "tram",
  "ship",
  "bus",
  "cableway",
]);

const modes = optional(
  Schema.Array(Mode).annotate({
    description: "Only these kinds of transport. All unless given.",
  })
);

export const Occupancy = Schema.Literals(["low", "medium", "high", "unknown"]);

export const Stop = Schema.Struct({
  id: Schema.NullOr(Schema.String).annotate({
    description:
      "The stop's id in the national timetable (didok), such as 8503000; null for an address or a place.",
  }),
  name: Schema.String,
  location: Schema.NullOr(Point),
});
export type Stop = typeof Stop.Type;

/** A stop on the way, as planned and as now expected. */
export const Call = Schema.Struct({
  stop: Stop,
  arrival: Schema.NullOr(Iso),
  departure: Schema.NullOr(Iso),
  platform: Schema.NullOr(Schema.String),
  delay_minutes: Schema.NullOr(Schema.Int).annotate({
    description:
      "How late it is expected, in minutes; null when nothing is known.",
  }),
  expected_arrival: Schema.NullOr(Iso),
  expected_departure: Schema.NullOr(Iso),
  expected_platform: Schema.NullOr(Schema.String).annotate({
    description:
      "The platform now announced, when it differs from the planned one.",
  }),
  cancelled: Schema.NullOr(Schema.Boolean).annotate({
    description:
      "Whether it is cancelled. Null means that the source doesn't tell, never that it runs: journeys don't tell, a station's departures do.",
  }),
});
export type Call = typeof Call.Type;

export const Line = Schema.Struct({
  category: Schema.String.annotate({ description: "IC, IR, S, T, B, …" }),
  number: Schema.NullOr(Schema.String),
  name: Schema.String.annotate({
    description: "As written on the train: IC 1, S 12.",
  }),
  operator: Schema.NullOr(Schema.String),
  direction: Schema.NullOr(Schema.String),
});

export const TripRef = Schema.Struct({
  id: Schema.String,
  date: Schema.String,
}).annotate({
  description: "Give it to swiss-open-data::transit::trip for every stop.",
});

export const Leg = Schema.Struct({
  kind: Schema.Literals(["ride", "walk"]),
  line: Schema.NullOr(Line),
  trip: Schema.NullOr(TripRef),
  from: Call,
  to: Call,
  stops: Schema.Array(Call).annotate({
    description:
      "Every stop of a ride from where it is boarded to where it is left.",
  }),
  walk_seconds: Schema.NullOr(Schema.Int),
});

export const Journey = Schema.Struct({
  from: Call,
  to: Call,
  duration_seconds: Schema.Int,
  transfers: Schema.Int,
  products: Schema.Array(Schema.String),
  occupancy_first: Occupancy,
  occupancy_second: Occupancy,
  legs: Schema.Array(Leg),
});
export type Journey = typeof Journey.Type;

export const Departure = Schema.Struct({
  line: Line,
  at: Call.annotate({
    description: "The departure (or arrival) at this station.",
  }),
  trip: Schema.NullOr(TripRef),
  occupancy_first: Occupancy,
  occupancy_second: Occupancy,
});

const failures = Schema.Union([SourceFailure, NotFound]);

export const findStations = defineFunction({
  title: "Find a stop",
  description:
    "Finds stops by name, or the stops nearest a point. Use it when a name is ambiguous, then pass the exact name or id on.",
  error: failures,
  id: "swiss-open-data::transit::stations",
  input: Schema.Struct({
    query: optional(
      Schema.String.annotate({
        description: "A name as people say it: Bern, Lausanne, Bern Wankdorf.",
      })
    ),
    near: optional(Point),
    limit: limit(20, 10, "stops"),
  }),
  output: Schema.Struct({
    more: Schema.Boolean.annotate({
      description:
        "Whether there can be more stops than these: give a fuller name or a nearer point to see them.",
    }),
    stations: Schema.Array(
      Schema.Struct({
        ...Stop.fields,
        distance_meters: Schema.NullOr(Schema.Int),
      })
    ),
  }),
  readOnly: true,
});

export const departures = defineFunction({
  title: "Show departures",
  description:
    "The departure board of a station, every operator: lines, directions, platforms, delays and cancellations, as the station's screens show them.",
  error: failures,
  id: "swiss-open-data::transit::departures",
  input: Schema.Struct({
    station: Schema.String.annotate({
      description: "A station's name or id, such as Bern or 8507000.",
    }),
    at: optional(LocalTime),
    arrivals: optional(
      Schema.Boolean.annotate({ description: "The arrival board instead." })
    ),
    modes,
    limit: limit(40, 15, "departures"),
  }),
  output: Schema.Struct({
    station: Stop,
    more: Schema.Boolean.annotate({
      description: "Whether the board goes on after these.",
    }),
    next_at: Schema.NullOr(LocalTime).annotate({
      description:
        "Where the board goes on: ask again with it as at, and what leaves in that very minute can come twice. Null when it doesn't go on, or when one minute holds more than limit: then ask for a larger limit.",
    }),
    departures: Schema.Array(Departure),
  }),
  readOnly: true,
});

export const journeys = defineFunction({
  title: "Plan a journey",
  description:
    "Journeys from A to B by public transport, with real-time delays, platform changes, occupancy and every leg. From and to may be stops, addresses or places. The source doesn't tell here whether a train is cancelled, so cancelled is null: swiss-open-data::transit::departures tells.",
  error: failures,
  id: "swiss-open-data::transit::journeys",
  input: Schema.Struct({
    from: Schema.String.annotate({
      description:
        "A stop, an address or a place: Bern, Bundesplatz 3 Bern, or lat,lon.",
    }),
    to: Schema.String,
    via: optional(
      Schema.Array(Schema.String).check(Schema.isMaxLength(2)).annotate({
        description: "Up to two stops to pass through.",
      })
    ),
    at: optional(LocalTime),
    arrive_by: optional(
      Schema.Boolean.annotate({
        description: "at is the time to arrive by, not to leave at.",
      })
    ),
    modes,
    limit: limit(16, 4, "journeys"),
    page: optional(
      Schema.Int.check(
        Schema.isBetween({ maximum: 10, minimum: -10 })
      ).annotate({
        description:
          "1 for the next journeys after these, -1 for the ones before.",
      })
    ),
  }),
  output: Schema.Struct({
    next_page: Schema.NullOr(Schema.Int).annotate({
      description:
        "These are not all: later journeys are on this page, with everything else asked the same. Null when nothing was found, or after page 10: then ask with a later at.",
    }),
    previous_page: Schema.NullOr(Schema.Int).annotate({
      description: "The page with the journeys before these, or null.",
    }),
    journeys: Schema.Array(Journey),
  }),
  readOnly: true,
});

export const trip = defineFunction({
  title: "Follow one train, bus or tram",
  description:
    "Every stop of one train, bus or tram run, with real-time times: where it is now and where it goes.",
  error: failures,
  id: "swiss-open-data::transit::trip",
  input: TripRef,
  output: Schema.Struct({
    line: Line,
    stops: Schema.Array(Call),
  }),
  readOnly: true,
});

const Prices = Schema.Struct({
  full: Schema.NullOr(Schema.Finite),
  half_fare: Schema.NullOr(Schema.Finite).annotate({
    description: "With a Half Fare travelcard.",
  }),
});

export const fare = defineFunction({
  title: "Show what a journey costs",
  description:
    "The single-ticket price of a journey, first and second class, full and with Half Fare. Pick the journey with swiss-open-data::transit::journeys first, then pass its from, to and departure.",
  error: failures,
  id: "swiss-open-data::transit::fare",
  input: Schema.Struct({
    from: Schema.String,
    to: Schema.String,
    via: optional(Schema.Array(Schema.String).check(Schema.isMaxLength(2))),
    departure: Schema.String.check(
      Schema.isPattern(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/u
      )
    ).annotate({
      description:
        "The journey's departure, as swiss-open-data::transit::journeys gave it.",
    }),
  }),
  output: Schema.Struct({
    currency: Schema.String,
    product: Schema.String.annotate({
      description: "The ticket, such as Streckenbillett.",
    }),
    first: Prices,
    second: Prices,
    journey: Journey,
  }),
  readOnly: true,
});

export const Disruption = Schema.Struct({
  id: Schema.String.annotate({
    description: "SBB's notice, as its link or title and time.",
  }),
  title: Schema.String,
  description: Schema.String,
  starts: Schema.NullOr(Iso),
  ends: Schema.NullOr(Iso),
  published: Schema.NullOr(Iso),
  link: Schema.NullOr(Schema.String),
  operator: Schema.NullOr(Schema.String),
  lines: Schema.Array(Schema.String).annotate({
    description:
      "The lines the notice names as affected, such as S12 or IC5; empty when it names none.",
  }),
});

export type Disruption = typeof Disruption.Type;

export const disruptions = defineFunction({
  title: "List rail disruptions",
  description:
    "Disruptions and planned work on Swiss railways from SBB's open rail traffic information: interruptions, replacement buses, construction. Filter by a line (S12, IC 5) or a place. SBB's list can stand still for weeks: then unknown says since when, and the answer is that nobody knows, never that there are none. A station's departures show cancellations as they happen.",
  error: SourceFailure,
  id: "swiss-open-data::transit::disruptions",
  input: Schema.Struct({
    query: optional(
      Schema.String.annotate({
        description: "A line or a place, such as S12 or Olten.",
      })
    ),
    current: optional(
      Schema.Boolean.annotate({
        description: "Only what is in effect now or later. Default true.",
      })
    ),
    limit: limit(50, 10, "disruptions"),
    offset: optional(
      Schema.Int.check(
        Schema.isBetween({ maximum: 9000, minimum: 0 })
      ).annotate({ description: "How many to pass over. Default 0." })
    ),
  }),
  output: Schema.Struct({
    unknown: Schema.NullOr(Schema.String).annotate({
      description:
        "Why this answer can't say what is disrupted now, to be passed on; null when SBB's list is up to date.",
    }),
    newest_notice: Schema.NullOr(Iso).annotate({
      description: "When SBB's list got its newest notice, on any subject.",
    }),
    total: Schema.Int.annotate({
      description:
        "How many notices in the list fit, before limit and offset; more than disruptions holds means that there are others.",
    }),
    disruptions: Schema.NullOr(Schema.Array(Disruption)).annotate({
      description:
        "Empty when there are none; null when that isn't known, as unknown says.",
    }),
  }),
  readOnly: true,
});
