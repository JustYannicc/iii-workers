/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Weather for a place in Switzerland: MeteoSwiss's local forecast, the one its app shows for each
// postcode, and MeteoSwiss's official warnings as it publishes them in CAP through MeteoAlarm.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { NotFound, SourceFailure } from "./errors.ts";
import { Day, language, optional, Point, Postcode } from "./shared.ts";

const where = {
  postcode: optional(Postcode),
  near: optional(Point.annotate({ description: "A point in Switzerland." })),
};

export const forecast = defineFunction({
  description:
    "MeteoSwiss's daily forecast at the forecast station nearest a postcode or a point, up to nine days: low and high temperature, rain, and MeteoSwiss's weather symbol.",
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
    station: Schema.Struct({
      name: Schema.String,
      height_meters: Schema.NullOr(Schema.Finite),
      location: Point,
      distance_meters: Schema.Int.annotate({
        description: "How far it is from the place asked about.",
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
  above_meters: Schema.NullOr(Schema.Finite).annotate({
    description: "Valid only above this height, for mountain warnings.",
  }),
  onset: Schema.NullOr(Schema.String),
  expires: Schema.NullOr(Schema.String),
  sender: Schema.String,
});

export type Warning = typeof Warning.Type;

export const warnings = defineFunction({
  description:
    "MeteoSwiss's official weather warnings in force or announced (see onset), for a postcode, a point or all of Switzerland: storms, thunderstorms, heavy rain and snow, heat, frost, black ice, forest fire.",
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
  }),
  output: Schema.Struct({ warnings: Schema.Array(Warning) }),
  readOnly: true,
});
