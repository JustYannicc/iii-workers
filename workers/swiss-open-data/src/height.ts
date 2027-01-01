// How high a point lies, from the federal elevation model (api3.geo.admin.ch), which takes points in
// Switzerland's own coordinates.
import { Effect, Schema } from "effect";

import type { Point } from "./contracts.ts";
import { Sources } from "./source.ts";

/**
 * A point in Switzerland's coordinates (LV95) in whole meters, by swisstopo's published
 * approximation, which is right to about a meter.
 */
export const swissCoordinates = ({ latitude, longitude }: Point) => {
  const north = (latitude * 3600 - 169_028.66) / 10_000;
  const east = (longitude * 3600 - 26_782.5) / 10_000;
  return {
    easting: Math.round(
      2_600_072.37 +
        211_455.93 * east -
        10_938.51 * east * north -
        0.36 * east * north ** 2 -
        44.54 * east ** 3
    ),
    northing: Math.round(
      1_200_147.07 +
        308_807.95 * north +
        3745.25 * east ** 2 +
        76.63 * north ** 2 -
        194.56 * east ** 2 * north +
        119.79 * north ** 3
    ),
  };
};

const Height = Schema.Struct({
  height: Schema.Union([Schema.String, Schema.Finite]),
});

/** A point's height in meters; null abroad, or when the service can't say. */
export const heightAt = (point: Point) =>
  Effect.gen(function* readHeight() {
    const sources = yield* Sources;
    const found = yield* sources.json(
      {
        fresh: "1 day",
        query: { ...swissCoordinates(point), sr: 2056 },
        source: "api3.geo.admin.ch",
        url: "https://api3.geo.admin.ch/rest/services/height",
      },
      Height
    );
    const height = Number(found.height);
    return Number.isFinite(height) ? height : null;
  }).pipe(Effect.orElseSucceed(() => null));
