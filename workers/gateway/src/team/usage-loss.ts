import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { quarter } from "ledger/contracts";
import { day } from "ledger/ingest";

interface Range {
  readonly first: number;
  readonly through: number;
  readonly opening: boolean;
}

// Keep the only quarter that can still take calls out of the closed tail.
// A second takeover in the same quarter inherits the original reservation.
export const takeoverRanges = (
  first: number,
  through: number
): readonly Range[] => {
  if (first > through) {
    return [];
  }
  const opening = { first: through, through, opening: true };
  return first === through
    ? [opening]
    : [{ first, through: through - quarter, opening: false }, opening];
};

// Eligibility only. The writer must hold the quarter and retention locks
// and check the generation and reserved slots in the same transaction.
export const rangeReady = (
  { first, through }: Range,
  databaseNow: number,
  gatewayNow: number
) =>
  Effect.gen(function* checkRange() {
    if (
      !Number.isSafeInteger(databaseNow) ||
      !Number.isSafeInteger(gatewayNow) ||
      through + quarter > Math.min(databaseNow, gatewayNow) ||
      databaseNow > first + 30 * day
    ) {
      return false;
    }
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ ready: boolean }>`SELECT
      NOT EXISTS (SELECT FROM gateway_outbox WHERE bucket BETWEEN ${first} AND ${through})
      AND NOT EXISTS (SELECT FROM ledger_intervals WHERE bucket BETWEEN ${first} AND ${through})
      AND NOT EXISTS (
        SELECT FROM (SELECT delivery, bucket FROM gateway_usage_admissions
          WHERE bucket BETWEEN ${first} AND ${through}) a
        FULL JOIN (SELECT delivery, bucket FROM ledger_attempts
          WHERE bucket BETWEEN ${first} AND ${through}) r USING (delivery, bucket)
        WHERE a.delivery IS NULL OR r.delivery IS NULL
      ) AS ready`;
    return row?.ready === true;
  });
