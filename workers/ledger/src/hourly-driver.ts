import { Clock, Effect } from "effect";
import type { Layer } from "effect";
import type { SqlClient } from "effect/sql";

import type { Commitments } from "./hourly-evidence.ts";
import { readHourlyUsage } from "./hourly-reader.ts";
import { restricted } from "./ingest.ts";

/** The read on an explicit clock, which decides freshness, the calendar window
 * and the timeout whatever Clock the caller's context or the layer holds.
 * Hosts call runHourlyRead; tests pass a test clock here. */
export const runHourlyReadOn = <E>(
  database: Layer.Layer<SqlClient.SqlClient, E>,
  trusted: Commitments,
  clock: Clock.Clock
) =>
  readHourlyUsage(trusted).pipe(
    Effect.provideService(Clock.Clock, clock),
    Effect.provide(database, { local: true }),
    Effect.timeout("20 seconds"),
    restricted,
    Effect.provideService(Clock.Clock, clock)
  );

// Only the trusted host supplies the layer, such as PgClient.layer, and the
// commitments. Own the layer's lifetime for one read, on the system clock.
export const runHourlyRead = <E>(
  database: Layer.Layer<SqlClient.SqlClient, E>,
  trusted: Commitments
) => runHourlyReadOn(database, trusted, Clock.Clock.defaultValue());
