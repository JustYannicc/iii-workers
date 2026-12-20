import { Effect } from "effect";
import type { Layer } from "effect";
import type { SqlClient } from "effect/sql";

import { readHourlyUsage } from "./hourly-reader.ts";
import { restricted } from "./ingest.ts";

// Only the trusted host supplies the layer, such as PgClient.layer. Own its
// lifetime for one read.
export const runHourlyRead = <E>(
  database: Layer.Layer<SqlClient.SqlClient, E>
) =>
  readHourlyUsage.pipe(
    Effect.provide(database, { local: true }),
    Effect.timeout("20 seconds"),
    restricted
  );
