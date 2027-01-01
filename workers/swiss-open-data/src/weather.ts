// The forecast: MeteoSwiss's local forecast (open data on the federal STAC catalogue), one CSV per
// parameter for every postcode, station and mountain point, recomputed hourly. The daily files are
// a quarter of a megabyte; the hourly ones are 30 MB each, too much to fetch for one answer, so
// this worker gives days.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { forecast, NotFound } from "./contracts.ts";
import type { Point, SourceFailure } from "./contracts.ts";
import { csvRows } from "./csv.ts";
import { heightAt } from "./height.ts";
import { Sources } from "./source.ts";

const METEOSWISS = "data.geo.admin.ch (MeteoSwiss)";
const COLLECTION = "ch.meteoschweiz.ogd-local-forecasting";
const FILES = `https://data.geo.admin.ch/${COLLECTION}`;
const STAC = `https://data.geo.admin.ch/api/stac/v1/collections/${COLLECTION}`;

export interface ForecastPoint {
  readonly id: string;
  /** 1: a forecast station, 2: a postcode, 3: a mountain point. */
  readonly kind: string;
  readonly name: string;
  readonly postcode: string | null;
  readonly height: number | null;
  readonly location: Point;
}

const numberOr = (text: string | undefined): number | null => {
  if (text === undefined || text.trim() === "") {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

/** Every point MeteoSwiss forecasts for: postcodes, stations, mountain points. */
export const forecastPoints = Effect.gen(function* forecastPoints() {
  const sources = yield* Sources;
  const text = yield* sources.text({
    encoding: "latin1",
    fresh: "1 day",
    source: METEOSWISS,
    url: `${FILES}/ogd-local-forecasting_meta_point.csv`,
  });
  return csvRows(text).rows.flatMap((row): ForecastPoint[] => {
    const latitude = numberOr(row.point_coordinates_wgs84_lat);
    const longitude = numberOr(row.point_coordinates_wgs84_lon);
    if (latitude === null || longitude === null) {
      return [];
    }
    const postcode = (row.postal_code ?? "").trim();
    return [
      {
        height: numberOr(row.point_height_masl),
        id: (row.point_id ?? "").trim(),
        kind: (row.point_type_id ?? "").trim(),
        location: { latitude, longitude },
        name: (row.point_name ?? "").trim(),
        postcode: postcode === "" ? null : postcode,
      },
    ];
  });
});

const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** The distance between two points in meters, on a sphere. */
export const metersBetween = (a: Point, b: Point): number => {
  const dLat = radians(b.latitude - a.latitude);
  const dLon = radians(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.latitude)) *
      Math.cos(radians(b.latitude)) *
      Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
};

export interface Place {
  readonly location: Point;
  /** The postcode's place name and height; null for a point, whose height `heightAt` knows. */
  readonly name: string | null;
  readonly height: number | null;
}

/** Where a call means: its postcode's centre, else its point. */
export const placeFor = (input: {
  readonly postcode?: string | undefined;
  readonly near?: Point | undefined;
}) =>
  Effect.gen(function* findPlace(): Effect.fn.Return<
    Place,
    NotFound | SourceFailure,
    Sources
  > {
    if (input.postcode !== undefined) {
      const points = yield* forecastPoints;
      const found = points.find(
        (point) => point.kind === "2" && point.postcode === input.postcode
      );
      if (found === undefined) {
        return yield* new NotFound({ given: input.postcode, what: "postcode" });
      }
      return found;
    }
    if (input.near === undefined) {
      return yield* new NotFound({
        given: "",
        what: "place: give a postcode or near",
      });
    }
    return { height: null, location: input.near, name: null };
  });

/**
 * How much distance a meter of height counts as when a station is chosen: 100 meters up or down are
 * like 1.5 km away. Measured on one run's hourly files, which also hold MeteoSwiss's own forecast for
 * every postcode: the day's high was 0.77 degrees off on average by distance alone, 0.47 with this,
 * and the rain no worse. More weight helps the temperature further, and takes stations from beyond
 * the next ridge.
 */
const METERS_PER_METER_OF_HEIGHT = 15;

/**
 * The forecast station that fits a place best, by distance and height. MeteoSwiss's daily files hold
 * its stations only; the hourly files that also hold every postcode are 30 MB each.
 */
const stationFor = (place: Place) =>
  Effect.gen(function* findStationFor() {
    const points = yield* forecastPoints;
    const [best] = points
      .filter((point) => point.kind === "1")
      .map((point) => {
        const distance = metersBetween(point.location, place.location);
        const above =
          point.height === null || place.height === null
            ? null
            : Math.round(point.height - place.height);
        return {
          above,
          distance,
          far: distance + Math.abs(above ?? 0) * METERS_PER_METER_OF_HEIGHT,
          point,
        };
      })
      .toSorted((a, b) => a.far - b.far);
    if (best === undefined) {
      const { latitude, longitude } = place.location;
      return yield* new NotFound({
        given: `${latitude},${longitude}`,
        what: "forecast station",
      });
    }
    return best;
  });

/** From here on, a station's height (about two degrees) or distance is worth a word. */
const HEIGHT_WORTH_SAYING = 300;
const DISTANCE_WORTH_SAYING = 20_000;
/** How much colder it usually is a meter higher up, in degrees. */
const COLDER_PER_METER = 0.0065;

/** What to know before passing the station's forecast on as the place's; null when it fits. */
const misfit = (above: number | null, distance: number): string | null => {
  const words: string[] = [];
  if (above === null) {
    words.push(
      "How high the place lies isn't known, so the station may be much higher or lower, and colder or warmer, than it."
    );
  } else if (Math.abs(above) >= HEIGHT_WORTH_SAYING) {
    const degrees = Math.round(Math.abs(above) * COLDER_PER_METER);
    words.push(
      `The station lies ${Math.abs(above)} m ${above > 0 ? "higher" : "lower"} than the place, where it is usually about ${degrees} degrees ${above > 0 ? "warmer" : "colder"} than this forecast says.`
    );
  }
  if (distance >= DISTANCE_WORTH_SAYING) {
    words.push(
      `The station is ${Math.round(distance / 1000)} km away, so the weather at the place can be different.`
    );
  }
  return words.length === 0 ? null : words.join(" ");
};

const DAILY = ["tre200dn", "tre200dx", "rka150d0", "jp2000d0"] as const;

const Items = Schema.Struct({
  features: Schema.Array(
    Schema.Struct({
      assets: Schema.Record(
        Schema.String,
        Schema.Struct({ href: Schema.String })
      ),
      id: Schema.String,
    })
  ),
});

/** The newest run that has every daily file, and their addresses. */
const latestRun = Effect.gen(function* latestRun() {
  const sources = yield* Sources;
  const items = yield* sources.json(
    {
      fresh: "10 minutes",
      query: { limit: 10 },
      source: METEOSWISS,
      url: `${STAC}/items`,
    },
    Items
  );
  const runs = new Map<string, Map<string, string>>();
  for (const item of items.features) {
    for (const [name, asset] of Object.entries(item.assets)) {
      const { parameter, run } =
        /\.(?<run>\d{12})\.(?<parameter>[a-z0-9]{8})\.csv$/u.exec(name)
          ?.groups ?? {};
      if (run !== undefined && parameter !== undefined) {
        const files = runs.get(run) ?? new Map<string, string>();
        files.set(parameter, asset.href);
        runs.set(run, files);
      }
    }
  }
  const [complete] = [...runs.entries()]
    .filter(([, files]) => DAILY.every((parameter) => files.has(parameter)))
    .toSorted(([a], [b]) => b.localeCompare(a));
  if (complete === undefined) {
    return yield* new NotFound({
      given: COLLECTION,
      what: "complete forecast run",
    });
  }
  return { files: complete[1], run: complete[0] };
});

/** One parameter's values for one point, by day (YYYY-MM-DD). */
const valuesFor = (url: string, pointId: string) =>
  Effect.gen(function* readValuesFor() {
    const sources = yield* Sources;
    const text = yield* sources.text({
      fresh: "1 hour",
      source: METEOSWISS,
      url,
    });
    const values = new Map<string, number | null>();
    const prefix = `${pointId};`;
    for (const line of text.split("\n")) {
      if (line.startsWith(prefix)) {
        const fields = line.trim().split(";");
        const date = fields.at(2) ?? "";
        const value = fields.at(3);
        values.set(
          `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`,
          numberOr(value)
        );
      }
    }
    return values;
  });

const today = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zurich" }).format(
    new Date()
  );

export const forecastLive = implement(forecast, (input) =>
  Effect.gen(function* forecastHandler() {
    const log = yield* EvlogLogger;
    log.set({
      weather: { near: input.near !== undefined, postcode: input.postcode },
    });
    const named = yield* placeFor(input);
    const place = {
      ...named,
      height: named.height ?? (yield* heightAt(named.location)),
    };
    const { above, distance, point } = yield* stationFor(place);
    const { files, run } = yield* latestRun;
    const [low, high, rain, symbol] = yield* Effect.forEach(
      DAILY,
      (parameter) => valuesFor(files.get(parameter) ?? "", point.id),
      { concurrency: 4 }
    );
    const from = today();
    const days = [...(high?.keys() ?? [])]
      .filter((date) => date >= from)
      .toSorted()
      .slice(0, input.days ?? 5)
      .map((date) => {
        const pictogram = symbol?.get(date) ?? null;
        return {
          date,
          high_celsius: high?.get(date) ?? null,
          low_celsius: low?.get(date) ?? null,
          precipitation_mm: rain?.get(date) ?? null,
          symbol: pictogram === null ? null : Math.round(pictogram),
        };
      });
    log.set({ weather: { above, days: days.length, point: point.id, run } });
    return {
      caution: misfit(above, distance),
      days,
      issued: `${run.slice(0, 4)}-${run.slice(4, 6)}-${run.slice(6, 8)}T${run.slice(8, 10)}:${run.slice(10, 12)}Z`,
      place: { height_meters: place.height, name: place.name },
      station: {
        above_place_meters: above,
        distance_meters: Math.round(distance),
        height_meters: point.height,
        location: point.location,
        name: point.name,
      },
    };
  })
);
