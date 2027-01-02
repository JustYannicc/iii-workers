// What it is like at a place right now, as Maps shows it: weather and air quality.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, language, Location, costs } from "./shared.ts";

const optional = Schema.optionalKey;

const at = Schema.Struct({ ...Location.fields, account, language });

export const currentWeather = defineFunction({
  title: "Show the weather now",
  description: `The weather at a point now: conditions, temperature and how it feels, rain, wind, humidity and UV, in the units setting. ${costs("about $0.00015")}`,
  error: Failure,
  id: "google-maps::weather::current",
  input: at,
  output: Schema.Struct({
    condition: optional(
      Schema.String.annotate({ description: "In words: Light rain." })
    ),
    daytime: optional(Schema.Boolean),
    feels_like: optional(Schema.Finite),
    humidity_percent: optional(Schema.Int),
    rain_chance_percent: optional(Schema.Int),
    temperature: optional(Schema.Finite),
    temperature_unit: optional(
      Schema.String.annotate({ description: "CELSIUS or FAHRENHEIT." })
    ),
    time: optional(Schema.String),
    time_zone: optional(Schema.String),
    uv_index: optional(Schema.Int),
    wind_direction: optional(
      Schema.String.annotate({ description: "Where from, such as NORTH_WEST." })
    ),
    wind_speed: optional(Schema.Finite),
    wind_unit: optional(Schema.String),
  }),
  readOnly: true,
});

const Index = Schema.Struct({
  aqi: optional(Schema.Int),
  category: optional(
    Schema.String.annotate({ description: "In words: Good air quality." })
  ),
  code: Schema.String.annotate({
    description: "uaqi for Google's universal index, else the local one.",
  }),
  dominant_pollutant: optional(Schema.String),
  name: optional(Schema.String),
});

export const currentAirQuality = defineFunction({
  title: "Show the air quality now",
  description: `The air quality at a point now: Google's universal index and the local one, the main pollutant, and advice for most people. ${costs("about $0.005")}`,
  error: Failure,
  id: "google-maps::air-quality::current",
  input: at,
  output: Schema.Struct({
    advice: optional(Schema.String),
    indexes: Schema.Array(Index),
    time: optional(Schema.String),
  }),
  readOnly: true,
});
