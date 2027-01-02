import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { atEnd } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { question } from "iii-effect-adapters/questions";
import { bucketTime, quarter } from "ledger/contracts";
import { day, retentionTime } from "ledger/ingest";

import { takeoverRanges } from "./usage-loss.ts";
import { InvalidAttempt } from "./usage-turn.ts";

const invalid = Effect.fail(new InvalidAttempt());

// Both init and the writer use this definition. On a managed database init
// creates it as pool_owner and grants the runtime its narrow write access.
// An older standalone writer can still create it on first use.
export const initializeWriterClaim = SqlClient.SqlClient.use(
  (sql) => sql`CREATE TABLE IF NOT EXISTS gateway_usage_writer (
    singleton boolean PRIMARY KEY CHECK (singleton), pool text NOT NULL, generation bigint NOT NULL)`
);

const ensureWriterClaim = Effect.gen(function* ensureClaim() {
  const sql = yield* SqlClient.SqlClient;
  const [claim] = yield* sql<{ present: boolean }>`SELECT
    to_regclass('gateway_usage_writer') IS NOT NULL AS present`;
  if (claim?.present !== true) {
    yield* initializeWriterClaim;
  }
});

// The lease has excluded the previous process. Read its claim before the
// writer replaces it, so a cursor from another backup cannot move forward.
const previousWriter = SqlClient.SqlClient.use((sql) =>
  sql<{
    generation: number;
  }>`SELECT generation::float8 FROM gateway_usage_writer FOR UPDATE`.pipe(
    Effect.map(([row]) => row?.generation)
  )
);

export const claimWriter = (token: Generation) =>
  Effect.gen(function* claimGeneration() {
    const sql = yield* SqlClient.SqlClient;
    yield* ensureWriterClaim;
    const previous = yield* previousWriter;
    const claimed =
      yield* sql`INSERT INTO gateway_usage_writer VALUES (true, ${token.pool}, ${token.generation})
      ON CONFLICT (singleton) DO UPDATE SET generation=excluded.generation
      WHERE gateway_usage_writer.pool=excluded.pool AND gateway_usage_writer.generation < excluded.generation
      RETURNING singleton`;
    if (claimed.length !== 1) {
      return yield* invalid;
    }
    return previous;
  });

export const claimProgress = (
  token: Generation,
  previous: number | undefined,
  latest: number
) =>
  Effect.gen(function* reserveTail() {
    const sql = yield* SqlClient.SqlClient;
    // Storage inspection took the exclusive Ledger sweep lock. No seal
    // or receipt can commit between checking the tail and reserving it.
    const through = bucketTime(yield* retentionTime);
    const next = through + quarter;
    const future =
      yield* sql`SELECT FROM gateway_usage_admissions WHERE bucket > ${through} LIMIT 1`;
    if (latest > through || future.length || !Number.isSafeInteger(next)) {
      return yield* invalid;
    }
    const [cursor] = yield* sql<{
      generation: number;
      first: number;
      next: number;
    }>`SELECT generation::float8, first_bucket::float8 AS first,
      next_bucket::float8 AS next FROM gateway_usage_progress FOR UPDATE`;
    if (!cursor) {
      const leftovers = yield* sql`SELECT 1 FROM gateway_usage_ranges
        UNION ALL SELECT 1 FROM gateway_usage_admissions
        UNION ALL SELECT 1 FROM ledger_usage_losses LIMIT 1`;
      if (leftovers.length) {
        return yield* invalid;
      }
      yield* sql`INSERT INTO gateway_usage_progress VALUES (true,${token.generation},${next},${next})`;
      return { first: next, opening: through, generation: token.generation };
    }
    if (cursor.generation !== previous || cursor.next > next) {
      return yield* invalid;
    }
    for (const range of takeoverRanges(cursor.next, through)) {
      // No proof remains for an expired prefix. Leave the hole and keep
      // the opening quarter independent even after a very long outage.
      if (range.first < through - 30 * day) {
        continue;
      }
      const sealed = yield* sql`SELECT 1 FROM ledger_intervals
        WHERE bucket BETWEEN ${range.first} AND ${range.through} LIMIT 1`;
      if (sealed.length) {
        return yield* invalid;
      }
      yield* sql`INSERT INTO gateway_usage_ranges(generation,first_bucket,through_bucket,opening)
        VALUES (${token.generation},${range.first},${range.through},${range.opening})`;
      yield* sql`INSERT INTO ledger_usage_losses(bucket,generation,opening)
        SELECT b,${token.generation},${range.opening} FROM generate_series(
          ${range.first}::bigint,${range.through}::bigint,${quarter}::bigint) b`;
    }
    yield* sql`UPDATE gateway_usage_progress SET generation=${token.generation},next_bucket=${next}`;
    return {
      first: cursor.first,
      opening: through,
      generation: token.generation,
    };
  });

type Progress = Effect.Success<ReturnType<typeof claimProgress>>;

const recordAdmissions = (
  sql: SqlClient.SqlClient,
  progress: Progress,
  bucket: number,
  deliveries: readonly string[]
) => sql<{
  delivery: string;
}>`INSERT INTO gateway_usage_admissions(delivery,bucket)
      SELECT given.id::uuid, ${bucket}::bigint FROM gateway_usage_progress p
      CROSS JOIN jsonb_array_elements_text(${JSON.stringify(deliveries)}::jsonb) AS given(id)
      WHERE p.generation=${progress.generation} AND p.first_bucket=${progress.first}
        AND NOT EXISTS (SELECT FROM ledger_attempts WHERE delivery=given.id::uuid)
        AND ((p.next_bucket <= ${bucket} AND NOT EXISTS (
          SELECT FROM ledger_usage_losses WHERE bucket=${bucket})
          AND NOT EXISTS (SELECT FROM gateway_usage_ranges
            WHERE int8range(first_bucket, through_bucket, '[]') @> ${bucket}::bigint))
        OR (${bucket}::bigint = ${progress.opening} AND EXISTS (
          SELECT FROM gateway_usage_ranges r JOIN ledger_usage_losses l USING (generation,opening)
          WHERE r.opening AND r.first_bucket=${bucket} AND l.bucket=${bucket}
          AND r.generation <= p.generation AND r.finalized_at IS NULL)))
      RETURNING delivery`;

// Under the admission lock. Only the opening slot can still take calls
// after a takeover. A second restart there inherits its original owner.
// Answers with those the quarter takes. A closed or lost one takes none.
export const admissible = (
  progress: Progress,
  bucket: number,
  deliveries: readonly string[]
) =>
  Effect.gen(function* admitOpen() {
    if (bucket < progress.opening) {
      return [];
    }
    if (bucket < progress.first) {
      return deliveries;
    }
    const sql = yield* SqlClient.SqlClient;
    const taken = yield* recordAdmissions(sql, progress, bucket, deliveries);
    return taken.map(({ delivery }) => delivery);
  });

/** One delivery, which the quarter has to take or the transaction ends. */
export const admitUsage = (
  token: Generation,
  progress: Progress,
  bucket: number,
  delivery: string
) =>
  Effect.gen(function* recordAdmission() {
    if (bucket < progress.opening) {
      return yield* invalid;
    }
    if (bucket < progress.first) {
      return;
    }
    yield* atEnd(
      token,
      question(
        (sql) => recordAdmissions(sql, progress, bucket, [delivery]),
        Schema.Struct({ delivery: Schema.String }),
        (taken) => (taken.length === 1 ? Effect.void : invalid)
      )
    );
  });

// A failed certification is also a decision. Its hole must never be
// reclassified as part of a later restart.
export const advanceProgress = (generation: number, bucket: number) =>
  Effect.gen(function* moveCursor() {
    const sql = yield* SqlClient.SqlClient;
    const moved =
      yield* sql`UPDATE gateway_usage_progress SET next_bucket=${bucket + quarter}
      WHERE generation=${generation} AND next_bucket=${bucket} RETURNING singleton`;
    if (moved.length !== 1) {
      return yield* invalid;
    }
  });

// Only while this writer doesn't know whether its close of `bucket` was saved.
// The quarter's lock has excluded that transaction, so its result is visible
// now: undefined if nothing was saved, or whether there is a certificate.
export const savedClose = (generation: number, bucket: number) =>
  Effect.gen(function* findLostClose() {
    const sql = yield* SqlClient.SqlClient;
    const [cursor] = yield* sql<{
      next: number;
      sealed: boolean;
    }>`SELECT next_bucket::float8 AS next, EXISTS (
        SELECT FROM ledger_intervals WHERE bucket=${bucket}) AS sealed
      FROM gateway_usage_progress WHERE generation=${generation}`;
    if (cursor?.next === bucket) {
      return;
    }
    return cursor?.next === bucket + quarter
      ? { sealed: cursor.sealed }
      : yield* invalid;
  });
