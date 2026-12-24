import { given } from "connect/service";
// Weather and air quality at a point now: the Weather and Air Quality APIs, each on its own host.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { currentAirQuality, currentWeather } from "./contracts.ts";
import { defined } from "./defined.ts";
import { airQuality, weather } from "./service.ts";
import { localeFor } from "./settings.ts";

const optional = Schema.optionalKey;
const Degrees = Schema.Struct({
  degrees: optional(Schema.Finite),
  unit: optional(Schema.String),
});

const GoogleWeather = Schema.Struct({
  currentTime: optional(Schema.String),
  feelsLikeTemperature: optional(Degrees),
  isDaytime: optional(Schema.Boolean),
  precipitation: optional(
    Schema.Struct({
      probability: optional(Schema.Struct({ percent: optional(Schema.Int) })),
    })
  ),
  relativeHumidity: optional(Schema.Int),
  temperature: optional(Degrees),
  timeZone: optional(Schema.Struct({ id: optional(Schema.String) })),
  uvIndex: optional(Schema.Int),
  weatherCondition: optional(
    Schema.Struct({
      description: optional(Schema.Struct({ text: optional(Schema.String) })),
    })
  ),
  wind: optional(
    Schema.Struct({
      direction: optional(Schema.Struct({ cardinal: optional(Schema.String) })),
      speed: optional(
        Schema.Struct({
          unit: optional(Schema.String),
          value: optional(Schema.Finite),
        })
      ),
    })
  ),
});

const GoogleAir = Schema.Struct({
  dateTime: optional(Schema.String),
  healthRecommendations: optional(
    Schema.Struct({ generalPopulation: optional(Schema.String) })
  ),
  indexes: optional(
    Schema.Array(
      Schema.Struct({
        aqi: optional(Schema.Int),
        category: optional(Schema.String),
        code: Schema.String,
        displayName: optional(Schema.String),
        dominantPollutant: optional(Schema.String),
      })
    )
  ),
});

export const currentWeatherLive = implement(currentWeather, (input) =>
  Effect.gen(function* currentWeatherHandler() {
    const { language, units } = yield* localeFor(input);
    const now = yield* weather
      .send({
        account: input.account,
        method: "GET",
        path: "/v1/currentConditions:lookup",
        query: {
          languageCode: language,
          "location.latitude": input.latitude,
          "location.longitude": input.longitude,
          unitsSystem: units,
        },
      })
      .pipe(weather.as(GoogleWeather));
    return defined({
      condition: now.weatherCondition?.description?.text,
      daytime: now.isDaytime,
      feels_like: now.feelsLikeTemperature?.degrees,
      humidity_percent: now.relativeHumidity,
      rain_chance_percent: now.precipitation?.probability?.percent,
      temperature: now.temperature?.degrees,
      temperature_unit: now.temperature?.unit,
      time: now.currentTime,
      time_zone: now.timeZone?.id,
      uv_index: now.uvIndex,
      wind_direction: now.wind?.direction?.cardinal,
      wind_speed: now.wind?.speed?.value,
      wind_unit: now.wind?.speed?.unit,
    });
  })
);

export const currentAirQualityLive = implement(currentAirQuality, (input) =>
  Effect.gen(function* currentAirQualityHandler() {
    const log = yield* EvlogLogger;
    const { language } = yield* localeFor(input);
    const air = yield* airQuality
      .send({
        account: input.account,
        body: given({
          extraComputations: ["LOCAL_AQI", "HEALTH_RECOMMENDATIONS"],
          languageCode: language,
          location: { latitude: input.latitude, longitude: input.longitude },
        }),
        method: "POST",
        path: "/v1/currentConditions:lookup",
        reads: true,
      })
      .pipe(airQuality.as(GoogleAir));
    const indexes = (air.indexes ?? []).map((index) => ({
      code: index.code,
      ...defined({
        aqi: index.aqi,
        category: index.category,
        dominant_pollutant: index.dominantPollutant,
        name: index.displayName,
      }),
    }));
    log.set({ google_maps: { indexes: indexes.length } });
    return {
      indexes,
      ...defined({
        advice: air.healthRecommendations?.generalPopulation,
        time: air.dateTime,
      }),
    };
  })
);
