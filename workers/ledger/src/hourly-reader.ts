import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { calendars } from "./calendar.ts";
import { quarter } from "./contracts.ts";
import { hourlyUsage } from "./hourly.ts";
import { day, LedgerError, restricted } from "./ingest.ts";
import type { Interval } from "./queries.ts";

type Row = Interval & { readonly bucket: number };

// Trusted in-process use only. A seal does not authorize disclosure.
export const readHourlyUsage = Effect.gen(function* readHourlyUsage() {
  const zone = process.env.LEDGER_ZONE ?? "UTC";
  const now = yield* Clock.currentTimeMillis;
  const days = yield* Effect.try({
    try: () => calendars(now, 1, zone),
    catch: () => new LedgerError({ reason: "invalid" }),
  });
  const [previous, current] = days;
  if (!previous || !current) {
    return yield* new LedgerError({ reason: "invalid" });
  }
  if (days.some(({ from, to }) => to - from !== day || from % quarter !== 0)) {
    return hourlyUsage(now, zone, []);
  }

  // Keep the storage key independent of the certificate in one snapshot.
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<Row>`SELECT bucket::float8 AS bucket,certificate,cells
    FROM ledger_intervals WHERE bucket>=${previous.from} AND bucket<${current.to}
    ORDER BY bucket`;
  return hourlyUsage(now, zone, rows);
}).pipe(restricted);
