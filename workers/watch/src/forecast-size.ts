import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

import { aliases } from "./aliases.ts";
import { patternOf } from "./capture-format.ts";
import { captureBytes } from "./capture-layout.ts";
import type { RecordedMinute } from "./contracts.ts";
import { WatchUnavailable } from "./failure.ts";
import { verifyReading } from "./stored-reading.ts";

const sizes = [
  // Two cores, 2 GiB, 36 days. +50 took 13.494 s at 68 windows and
  // 13.915 s on 30 weekly routes. Two stages totaling 20 took 15.60 s.
  { windows: 68, cumulative: 20, single: 50 },
  // At 94 windows +35 took up to 14.247 s, +36 15.465 s and +50 18.279 s.
  { windows: 94, cumulative: 8, single: 35 },
] as const;

// The cumulative limit also identifies the tier checked again in the snapshot.
export const forecastLimit = (windows: number) =>
  sizes.find((size) => windows <= size.windows)?.cumulative;

export const singleLimit = (tier: ReturnType<typeof forecastLimit>) =>
  sizes.find((size) => size.cumulative === tier)?.single ?? tier;

// A legacy capture pays storage cost per route. For sizing, apply the
// writer's identity rule across models of the same provider account.
export const forecastWindows = (sample: typeof RecordedMinute.Type) => {
  const pattern = patternOf(sample);
  if (pattern) {
    return pattern.windows;
  }
  const distinct = new Set<string>();
  for (const { provider, account, windows } of sample.routes) {
    for (const window of windows) {
      distinct.add(JSON.stringify([provider, account, window]));
    }
  }
  return distinct.size;
};

const unavailable = () =>
  new WatchUnavailable({ message: "Forecast size unavailable" });

export const forecastLimitAt = (now: number) =>
  Effect.gen(function* latestSize() {
    const sql = yield* SqlClient.SqlClient;
    const names = yield* aliases;
    const fits = sql`octet_length(payload)::bigint + octet_length(proof) <= ${captureBytes}`;
    const [row] = yield* sql<{
      at_ms: string;
      payload: string | null;
      proof: string | null;
    }>`SELECT at_ms, CASE WHEN ${fits} THEN payload END AS payload,
        CASE WHEN ${fits} THEN proof END AS proof
      FROM watch_readings WHERE at_ms <= ${now}
      ORDER BY at_ms DESC LIMIT 1`;
    if (!row) {
      return forecastLimit(0);
    }
    const { at_ms, payload, proof } = row;
    if (payload === null || proof === null) {
      return yield* unavailable();
    }
    return yield* Effect.try({
      try: () =>
        forecastLimit(
          forecastWindows(verifyReading(names, { at_ms, payload, proof }))
        ),
      catch: unavailable,
    });
  }).pipe(privateSql, Effect.mapError(unavailable));

export const readForecastLimit = Clock.currentTimeMillis.pipe(
  Effect.flatMap(forecastLimitAt)
);
