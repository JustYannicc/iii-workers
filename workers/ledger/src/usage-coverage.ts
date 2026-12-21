import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Range } from "./calendar.ts";
import { bucketTime, quarter } from "./contracts.ts";
import { day, retentionTime } from "./ingest.ts";
import type { Interval } from "./intervals.ts";

// Only the certified subtotal can use this proof. A loss is never an Interval.
export interface UsageSnapshot {
  readonly rows: ReadonlyMap<number, Interval>;
  readonly lost: ReadonlySet<number>;
  readonly access: "absent" | "unreadable" | "claim" | "ready";
}

interface Reservation {
  readonly first: number;
  readonly through: number;
  readonly generation: number;
  readonly opening: boolean;
  readonly finalized: number | null;
  readonly slots: readonly number[];
  readonly reconciled: boolean;
}

interface Progress {
  readonly generation: number;
  readonly first: number;
  readonly next: number;
}

const aligned = (n: number) =>
  Number.isSafeInteger(n) && n >= 0 && n % quarter === 0;

// Retention can trim a prefix. It cannot remove an interior slot or the
// last slot of a retained, finalized range.
const complete = (range: Reservation, oldest: number, now: number) => {
  const { first, through, finalized, slots } = range;
  const [start] = slots;
  return (
    finalized !== null &&
    Number.isSafeInteger(finalized) &&
    finalized >= through + quarter &&
    finalized <= Math.min(now, first + 30 * day) &&
    range.reconciled &&
    start !== undefined &&
    start >= first &&
    start <= Math.max(first, oldest) &&
    slots.at(-1) === through &&
    slots.every((slot, i) => slot === start + i * quarter)
  );
};

// Each end is the aligned opening itself or one quarter before it.
const paired = (range: Reservation, opening: Reservation | undefined) =>
  range.opening
    ? range.first === range.through
    : opening?.opening === true &&
      opening.generation === range.generation &&
      opening.first === range.through + quarter;

const validProgress = (progress: Progress, databaseNow: number) =>
  Number.isSafeInteger(progress.generation) &&
  aligned(progress.first) &&
  aligned(progress.next) &&
  progress.next <= bucketTime(databaseNow) + quarter;

export const finalizedLosses = (
  ranges: readonly Reservation[],
  progress: Progress,
  now: number,
  intervalDays: number,
  databaseNow = now
) => {
  const lost = new Set<number>();
  if (
    !Number.isInteger(intervalDays) ||
    intervalDays < 30 ||
    intervalDays > 366 ||
    !validProgress(progress, databaseNow)
  ) {
    return lost;
  }
  const oldest = Math.ceil((now - intervalDays * day) / quarter) * quarter;
  let next = progress.first;
  let generation = 0;
  for (const [i, range] of ranges.entries()) {
    if (
      !paired(range, ranges[i + 1]) ||
      !aligned(range.first) ||
      range.first < next ||
      range.first > range.through ||
      range.through >= progress.next ||
      !Number.isSafeInteger(range.generation) ||
      range.generation <= generation ||
      range.generation > progress.generation
    ) {
      return new Set<number>();
    }
    next = range.through + quarter;
    if (range.opening) {
      ({ generation } = range);
    }
    // The opening quarter may still have work in flight. Its receipts
    // and completion time cannot decide the release of the closed prefix.
    if (complete(range, oldest, now)) {
      for (const slot of range.slots) {
        lost.add(slot);
      }
    }
  }
  return lost;
};

const access = Effect.gen(function* readerAccess() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    found: number;
    readable: boolean;
    claim: boolean;
  }>`
    SELECT count(*) FILTER (WHERE relname IN ('gateway_usage_progress',
      'gateway_usage_admissions','gateway_usage_ranges','ledger_usage_losses'))::int AS found,
      count(*) = 6 AND count(DISTINCT relname) = 6 AND bool_and(
        relkind='r' AND relpersistence='p' AND NOT relrowsecurity
        AND pg_catalog.pg_table_is_visible(oid)
        AND relnamespace=(SELECT relnamespace FROM pg_catalog.pg_class WHERE oid='ledger_intervals'::regclass)
        AND has_table_privilege(oid, 'SELECT')) AS readable,
      (SELECT count(*) = 1 AND bool_and(relkind='r' AND relpersistence='p'
        AND NOT relrowsecurity AND pg_catalog.pg_table_is_visible(oid)
        AND relnamespace=(SELECT relnamespace FROM pg_catalog.pg_class WHERE oid='ledger_intervals'::regclass)
        AND EXISTS (SELECT FROM pg_catalog.pg_attribute a
          WHERE a.attrelid=w.oid AND a.attname='generation' AND NOT a.attisdropped
            AND has_column_privilege(w.oid,a.attnum,'SELECT')))
        FROM pg_catalog.pg_class w WHERE relname='gateway_usage_writer'
          AND NOT pg_catalog.pg_is_other_temp_schema(relnamespace)) AS claim
      FROM pg_catalog.pg_class WHERE (relname IN ('gateway_usage_progress',
        'gateway_usage_admissions','gateway_usage_ranges','ledger_usage_losses')
        OR oid IN (to_regclass('ledger_attempts'),to_regclass('ledger_intervals')))
        AND NOT pg_catalog.pg_is_other_temp_schema(relnamespace)`;
  if (row?.found === 0) {
    return { state: "absent", readable: false } as const;
  }
  if (row?.claim !== true) {
    return { state: "claim", readable: row?.readable === true } as const;
  }
  return {
    state: row.readable ? "ready" : "unreadable",
    readable: row.readable,
  } as const;
});

const reservations = Effect.gen(function* readReservations() {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<Reservation>`SELECT r.first_bucket::float8 AS first, r.through_bucket::float8 AS through,
    r.generation::float8, r.opening, r.finalized_at::float8 AS finalized,
    ARRAY(SELECT bucket::float8 FROM ledger_usage_losses l
      WHERE l.generation=r.generation AND l.opening=r.opening ORDER BY bucket) AS slots,
    NOT EXISTS (SELECT FROM ledger_intervals WHERE bucket BETWEEN r.first_bucket AND r.through_bucket)
    AND CASE WHEN r.finalized_at IS NOT NULL THEN NOT EXISTS (
      SELECT FROM (SELECT delivery,bucket FROM gateway_usage_admissions
        WHERE bucket BETWEEN r.first_bucket AND r.through_bucket) a
      FULL JOIN (SELECT delivery,bucket FROM ledger_attempts
        WHERE bucket BETWEEN r.first_bucket AND r.through_bucket) t USING (delivery,bucket)
      GROUP BY delivery,bucket
      HAVING count(*) <> 1 OR bool_or(a.delivery IS NULL OR t.delivery IS NULL)
    ) ELSE false END AS reconciled
    FROM gateway_usage_ranges r ORDER BY r.first_bucket`;
});

// A report never waits on the writer. Make the claim, receipts, ranges
// and seals one observation even across a takeover or a retention sweep.
export const readUsage = ({ from, to }: Range) =>
  SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.gen(function* snapshot() {
        yield* sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
        yield* sql`SET LOCAL row_security = off`;
        const { state, readable } = yield* access;
        const rows = new Map<number, Interval>();
        const strict: UsageSnapshot = { rows, lost: new Set(), access: state };
        const intervals = yield* sql<
          Interval & { bucket: number }
        >`SELECT bucket::float8, certificate, cells
        FROM ledger_intervals WHERE bucket >= ${from} AND bucket < ${to}`;
        for (const { bucket, certificate, cells } of intervals) {
          if (rows.has(bucket)) {
            // A damaged restore can lose the primary key. Never let row
            // order pick which seal the day uses.
            return { ...strict, rows: new Map<number, Interval>() };
          }
          rows.set(bucket, { certificate, cells });
        }
        if (!readable) {
          return strict;
        }
        // Neither side of a contradiction can authorize publication.
        const conflicts = yield* sql<{
          bucket: number;
        }>`SELECT i.bucket::float8 FROM ledger_intervals i
        WHERE i.bucket >= ${from} AND i.bucket < ${to} AND (
          EXISTS (SELECT FROM ledger_usage_losses l WHERE l.bucket=i.bucket) OR
          EXISTS (SELECT FROM gateway_usage_ranges r
            WHERE int8range(r.first_bucket,r.through_bucket,'[]') @> i.bucket))`;
        for (const { bucket } of conflicts) {
          rows.delete(bucket);
        }
        if (state !== "ready") {
          return strict;
        }
        const ranges = yield* reservations;
        // Count before joining. A second, unmatched claim or cursor
        // must not disappear behind the generation comparison.
        const [progress] =
          yield* sql<Progress>`SELECT p.generation::float8, p.first_bucket::float8 AS first,
        p.next_bucket::float8 AS next FROM gateway_usage_progress p
        JOIN gateway_usage_writer w USING (generation)
        WHERE (SELECT count(*)=1 FROM gateway_usage_progress)
          AND (SELECT count(*)=1 FROM gateway_usage_writer)
          AND NOT EXISTS (SELECT FROM ledger_intervals WHERE bucket >= p.next_bucket)`;
        if (!progress) {
          return strict;
        }
        const databaseNow = yield* retentionTime;
        const now = Math.min(databaseNow, yield* Clock.currentTimeMillis);
        const lost = finalizedLosses(
          ranges,
          progress,
          now,
          Number(process.env.LEDGER_INTERVAL_DAYS ?? 181),
          databaseNow
        );
        return { rows, lost, access: state } satisfies UsageSnapshot;
      })
    )
  );
