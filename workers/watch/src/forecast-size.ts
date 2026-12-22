import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

import { aliases } from "./aliases.ts";
import { captureBytes } from "./capture-layout.ts";
import { WatchUnavailable } from "./failure.ts";
import { observations, verifyReading } from "./stored-reading.ts";

const sizes = [
  // Two cores, 2 GiB, 36 days: the slowest +20 read took 13.588 s.
  { windows: 68, maxAdded: 20 },
  // At 94 windows the slowest +8 read took 13.999 s on the same machines.
  { windows: 94, maxAdded: 8 },
] as const;

export const forecastLimit = (windows: number) =>
  sizes.find((size) => windows <= size.windows)?.maxAdded;

const unavailable = () =>
  new WatchUnavailable({ message: "Forecast size unavailable" });

export const readForecastLimit = Effect.gen(function* latestSize() {
  const now = yield* Clock.currentTimeMillis;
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
        observations(verifyReading(names, { at_ms, payload, proof })).windows
      ),
    catch: unavailable,
  });
}).pipe(privateSql, Effect.mapError(unavailable));
