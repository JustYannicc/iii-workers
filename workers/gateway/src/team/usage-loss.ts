import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { Generation } from "iii-effect-adapters/generation";
import { quarter } from "ledger/contracts";
import type { retentionTime } from "ledger/ingest";
import { day } from "ledger/ingest";

import { InvalidAttempt } from "./usage-turn.ts";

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
      NOT EXISTS (SELECT FROM gateway_outbox WHERE bucket BETWEEN ${first} AND ${through}
        AND turn->>'kind' IS DISTINCT FROM 'tool_week')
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

interface Pending extends Range {
  readonly generation: number;
}

// Keep lock order consistent with admission, delivery and sweep. Never
// lock an open quarter while closing an earlier one.
const lockRange = ({ first, through }: Range) =>
  Effect.gen(function* takeLocks() {
    const sql = yield* SqlClient.SqlClient;
    for (const key of [173_046, 173_045]) {
      yield* sql`SELECT pg_advisory_xact_lock(${key}::int, slot)
        FROM generate_series(${first / quarter}::int, ${through / quarter}::int) slot`;
    }
  });

const finalize = (range: Pending, time: typeof retentionTime) =>
  Effect.gen(function* completeRange() {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* time;
    if (!(yield* rangeReady(range, now, yield* Clock.currentTimeMillis))) {
      return;
    }
    // Loss buckets are aligned and unique. Count the entire key, so a
    // missing, misplaced or extra slot keeps the range pending.
    const { generation, opening, first, through } = range;
    yield* sql`UPDATE gateway_usage_ranges SET finalized_at=${now}
      WHERE generation=${generation} AND opening=${opening} AND finalized_at IS NULL
        AND first_bucket=${first} AND through_bucket=${through}
        AND (SELECT count(*)=${(through - first) / quarter + 1}::bigint
          AND bool_and(bucket BETWEEN ${first} AND ${through})
          FROM ledger_usage_losses WHERE generation=${generation} AND opening=${opening})
        AND (${opening}::boolean OR EXISTS (
          SELECT FROM gateway_usage_ranges WHERE generation=${generation}
            AND opening AND first_bucket=${through + quarter}))`;
  });

// Only the scheduled close pass runs this, under its own generation fence.
// An unresolved receipt in one range does not hold back the others.
export const finalizeLosses = (token: Generation, time: typeof retentionTime) =>
  Effect.gen(function* reconcileLosses() {
    const sql = yield* SqlClient.SqlClient;
    const database = yield* time;
    const cutoff = Math.min(database, yield* Clock.currentTimeMillis);
    const pending = yield* sql<Pending>`SELECT generation::float8, opening,
      first_bucket::float8 AS first, through_bucket::float8 AS through
      FROM gateway_usage_ranges WHERE finalized_at IS NULL
        AND through_bucket <= ${cutoff - quarter} AND first_bucket >= ${database - 30 * day}
      ORDER BY first_bucket`;
    if (!pending.length) {
      return;
    }
    const [owner] = yield* sql<{ first: number; next: number }>`SELECT
      p.first_bucket::float8 AS first, p.next_bucket::float8 AS next
      FROM gateway_usage_writer w JOIN gateway_usage_progress p USING (generation)
      WHERE w.pool=${token.pool} AND w.generation=${token.generation} FOR UPDATE OF w,p`;
    if (!owner) {
      return yield* new InvalidAttempt();
    }
    for (const range of pending) {
      if (
        range.generation > token.generation ||
        range.first < owner.first ||
        range.through >= owner.next
      ) {
        return yield* new InvalidAttempt();
      }
      yield* lockRange(range);
    }
    yield* sql`SELECT pg_advisory_xact_lock_shared(173045, -1)`;
    for (const range of pending) {
      yield* finalize(range, time);
    }
  });
