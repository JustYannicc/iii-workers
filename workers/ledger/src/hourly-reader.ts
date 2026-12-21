import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { calendars } from "./calendar.ts";
import { quarter } from "./contracts.ts";
import { hourlyRows } from "./hourly-cells.ts";
import { committed, matchedHours, unchanged } from "./hourly-evidence.ts";
import type { Commitments } from "./hourly-evidence.ts";
import { hourlyUsage } from "./hourly.ts";
import { day, LedgerError, restricted } from "./ingest.ts";

// Trusted in-process use only. Neither a seal nor a matching commitment
// authorizes disclosure. Time comes from the Clock it runs with; the driver
// pins the system clock.
export const readHourlyUsage = (trusted: Commitments) =>
  Effect.gen(function* readCommittedHours() {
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
    if (
      days.some(({ from, to }) => to - from !== day || from % quarter !== 0)
    ) {
      return hourlyUsage(now, zone, []);
    }
    const window = [previous.from, current.to] as const;
    const digests = committed(trusted, now, ...window);
    if (digests.size === 0) {
      return hourlyUsage(now, zone, []);
    }

    // Hash the exact text each row is decoded from, in the statement that reads it.
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly body: string }>`SELECT
      to_jsonb(i)::text AS body FROM ledger_intervals AS i
      WHERE bucket>=${previous.from} AND bucket<${current.to} ORDER BY bucket`;
    // The evidence must still be fresh once the rows are in hand.
    const later = yield* Clock.currentTimeMillis;
    if (!unchanged(digests, committed(trusted, later, ...window))) {
      return hourlyUsage(now, zone, []);
    }
    const matched = matchedHours(previous.from, digests, rows);
    return hourlyUsage(now, zone, hourlyRows(previous.from, matched));
  }).pipe(restricted);
