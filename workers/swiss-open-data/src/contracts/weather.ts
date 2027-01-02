/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Weather for a place in Switzerland: MeteoSwiss's local forecast, the one its app shows for each
// postcode, and MeteoSwiss's official warnings as it publishes them in CAP through MeteoAlarm.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { NotFound, SourceFailure } from "./errors.ts";
import { Day, language, limit, optional, Point, Postcode } from "./shared.ts";

const where = {
  postcode: optional(Postcode),
  near: optional(Point.annotate({ description: "A point in Switzerland." })),
};

export const forecast = defineFunction({
  title: "Show the weather forecast",
  description:
    "MeteoSwiss's daily forecast for a postcode or a point, up to nine days: low and high temperature, rain, and MeteoSwiss's weather symbol. It is the forecast of the station that fits the place best by distance and height; caution says when that one still lies much higher, lower or further away.",
  error: Schema.Union([SourceFailure, NotFound]),
  id: "swiss-open-data::weather::forecast",
  input: Schema.Struct({
    ...where,
    days: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 9, minimum: 1 })).annotate({
        description: "How many days from today, 1 to 9. Default 5.",
      })
    ),
  }),
  output: Schema.Struct({
    caution: Schema.NullOr(Schema.String).annotate({
      description:
        "What to say along with the forecast because the station doesn't fit the place well; null when it does.",
    }),
    place: Schema.Struct({
      name: Schema.NullOr(Schema.String).annotate({
        description:
          "The postcode's place the forecast is for, the first where a postcode has several; null for a point.",
      }),
      height_meters: Schema.NullOr(Schema.Finite),
    }),
    station: Schema.Struct({
      name: Schema.String,
      height_meters: Schema.NullOr(Schema.Finite),
      location: Point,
      distance_meters: Schema.Int.annotate({
        description: "How far it is from the place asked about.",
      }),
      above_place_meters: Schema.NullOr(Schema.Int).annotate({
        description:
          "How much higher than the place it lies, negative when lower; null when the place's height isn't known.",
      }),
    }),
    issued: Schema.String.annotate({
      description: "When MeteoSwiss computed it (UTC).",
    }),
    days: Schema.Array(
      Schema.Struct({
        date: Day,
        low_celsius: Schema.NullOr(Schema.Finite),
        high_celsius: Schema.NullOr(Schema.Finite),
        precipitation_mm: Schema.NullOr(Schema.Finite),
        symbol: Schema.NullOr(Schema.Int).annotate({
          description:
            // check-public: allow-next-line MeteoSwiss's public website
            "MeteoSwiss's pictogram number for the day; 1 is sunny, 101 and above are night symbols. Its icons are at https://www.meteoswiss.admin.ch.",
        }),
      })
    ),
  }),
  readOnly: true,
});

export const Warning = Schema.Struct({
  id: Schema.String.annotate({
    description:
      "The CAP alert's identifier; the same warning keeps it while it is updated.",
  }),
  event: Schema.String.annotate({
    description: "Heavy snowfall, Thunderstorm, Heat, …",
  }),
  level: Schema.Int.annotate({
    description:
      "MeteoSwiss's danger level, 1 (none or minor) to 5 (very high).",
  }),
  color: Schema.String.annotate({ description: "yellow, orange, red, …" }),
  severity: Schema.String,
  certainty: Schema.String,
  headline: Schema.String,
  description: Schema.String,
  instruction: Schema.NullOr(Schema.String),
  area: Schema.String.annotate({
    description: "The warning region, such as Küblis-Klosters.",
  }),
  below_meters: Schema.NullOr(Schema.Finite).annotate({
    description:
      "Valid only below this height, as black ice often is; null when there is no such limit.",
  }),
  above_meters: Schema.NullOr(Schema.Finite).annotate({
    description: "Valid only above this height, for mountain warnings.",
  }),
  onset: Schema.NullOr(Schema.String),
  expires: Schema.NullOr(Schema.String),
  sender: Schema.String,
});

export type Warning = typeof Warning.Type;

export const warnings = defineFunction({
  title: "List weather warnings",
  description:
    "MeteoSwiss's official weather warnings in force or announced (see onset), for a postcode, a point or all of Switzerland, the highest level first: storms, thunderstorms, heavy rain and snow, heat, frost, black ice, forest fire.",
  error: Schema.Union([SourceFailure, NotFound]),
  id: "swiss-open-data::weather::warnings",
  input: Schema.Struct({
    ...where,
    language,
    minimum_level: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 5, minimum: 1 })).annotate({
        description: "Leave out warnings below this level. Default 2.",
      })
    ),
    texts: optional(
      Schema.Boolean.annotate({
        description:
          "With each warning's full description and instruction. Default true for a place, false for all of Switzerland.",
      })
    ),
    limit: limit(500, 50, "warnings at most"),
  }),
  output: Schema.Struct({
    total: Schema.Int.annotate({
      description: "How many there are, one per warning region.",
    }),
    read_at: Schema.String.annotate({
      description:
        "When MeteoSwiss's warnings were read for this answer (UTC), at most five minutes ago.",
    }),
    left_out: Schema.Array(
      Schema.Struct({
        event: Schema.String,
        level: Schema.Int,
        regions: Schema.Int,
      })
    ).annotate({
      description:
        "What is in force or announced but not in warnings, by kind and level; empty when nothing is missing. Ask for a place, a higher minimum_level or a larger limit to see it.",
    }),
    warnings: Schema.Array(
      Schema.Struct({
        ...Warning.fields,
        description: Schema.NullOr(Schema.String).annotate({
          description: "Null when texts is false.",
        }),
        instruction: Schema.NullOr(Schema.String).annotate({
          description: "What to do; null when there is none or texts is false.",
        }),
      })
    ),
  }),
  readOnly: true,
});
