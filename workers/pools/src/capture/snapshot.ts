import { PgClient } from "@effect/sql-pg";
import { Effect } from "effect";
import type { Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { check, heldFor } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { managedSession } from "iii-effect-adapters/managed-postgres";
import { bucketTime, quarter } from "ledger/contracts";
import { day, retentionTime } from "ledger/ingest";
import { telemetryMessage, telemetryScope } from "pool-restore/telemetry";
import type { Coverage, Telemetry } from "pool-restore/telemetry";

import { unavailable } from "./pin.ts";

export const session = (url: Redacted.Redacted, transactionMs: number) =>
  managedSession(PgClient, transactionMs, {
    url,
    connectTimeout: 1000,
    startupParameters: {
      search_path: "pg_catalog, public",
      row_security: "off",
      statement_timeout: String(Math.min(transactionMs, 2000)),
      lock_timeout: "100",
      transaction_timeout: String(transactionMs),
      idle_in_transaction_session_timeout: String(transactionMs),
    },
  });

// The two clients have independent transaction services. Warm both connections
// before taking a lock. No earlier query may establish the reader's snapshot.
const fence = (
  token: Generation,
  reader: SqlClient.SqlClient,
  guard: SqlClient.SqlClient
) =>
  guard.withTransaction(
    Effect.gen(function* freezeWriters() {
      // Every outbox change holds FOR SHARE, even settlement and expiry.
      yield* guard`SELECT 1 FROM public.pool_leases WHERE pool=${token.pool} FOR UPDATE`;
      yield* check(token);
      yield* guard`SELECT pg_advisory_xact_lock(173045, -1)`;
      const [row] = yield* reader<{
        at: number;
      }>`SELECT pg_current_snapshot()::text,
        floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS at`;
      yield* heldFor(token, 500);
      if (!row || !Number.isSafeInteger(row.at)) {
        return yield* unavailable();
      }
      return row.at;
    }).pipe(Effect.provideService(SqlClient.SqlClient, guard))
  );

// Same projection as pool-restore/examples/telemetry.sql. Schema names are
// fixed and row filtering is forbidden. No identity or raw usage leaves SQL.
const project = (sql: SqlClient.SqlClient, token: Generation) =>
  sql<{ telemetry: Telemetry }>`WITH deliveries AS (
    SELECT encode(sha256(uuid_send(delivery)), 'hex') AS key, bucket,
      CASE WHEN ready THEN 'ready' ELSE 'pending' END AS state,
      encode(sha256(convert_to(to_jsonb(o)::text, 'UTF8')), 'hex') AS digest
      FROM public.gateway_outbox o
    UNION ALL
    SELECT encode(sha256(uuid_send(delivery)), 'hex'), bucket, 'recorded',
      encode(sha256(convert_to(to_jsonb(a)::text, 'UTF8')), 'hex')
      FROM public.ledger_attempts a
  ), seals AS (
    SELECT bucket, encode(sha256(convert_to(to_jsonb(i)::text, 'UTF8')), 'hex') AS digest
      FROM public.ledger_intervals i
  ), rates AS (
    SELECT retrieved, encode(sha256(convert_to(to_jsonb(p)::text, 'UTF8')), 'hex') AS digest
      FROM public.ledger_rates p
  )
  SELECT jsonb_build_object(
    'counts', jsonb_build_object(
      'outbox', (SELECT count(*) FROM public.gateway_outbox),
      'attempts', (SELECT count(*) FROM public.ledger_attempts),
      'seals', (SELECT count(*) FROM public.ledger_intervals),
      'rates', (SELECT count(*) FROM public.ledger_rates)
    ),
    'deliveries', coalesce((SELECT jsonb_agg(d ORDER BY key COLLATE "C") FROM deliveries d), '[]'::jsonb),
    'seals', coalesce((SELECT jsonb_agg(s ORDER BY bucket) FROM seals s), '[]'::jsonb),
    'rates', coalesce((SELECT jsonb_agg(p ORDER BY retrieved) FROM rates p), '[]'::jsonb)
  ) AS telemetry FROM public.gateway_usage_writer
  WHERE singleton AND pool=${token.pool} AND generation=${token.generation}::bigint
    AND current_setting('transaction_read_only') = 'on'
    AND current_setting('transaction_isolation') = 'repeatable read'
    AND current_setting('row_security') = 'off'`;

export const snapshot = (database: Redacted.Redacted, token: Generation) =>
  Effect.gen(function* captureSnapshot() {
    const guard = yield* SqlClient.SqlClient;
    yield* guard`SELECT 1`;
    return yield* Effect.gen(function* openReader() {
      const reader = yield* SqlClient.SqlClient;
      return yield* reader.withTransaction(
        Effect.gen(function* freezeSnapshot() {
          yield* reader`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
          const fencedAtMs = yield* fence(token, reader, guard);
          // Both locks have been released. The snapshot cannot move.
          const [row] = yield* project(reader, token);
          const capturedAtMs = yield* retentionTime;
          if (!row) {
            return yield* unavailable();
          }
          return { telemetry: row.telemetry, fencedAtMs, capturedAtMs };
        })
      );
    }).pipe(Effect.provide(session(database, 3000), { local: true }));
  });

export const messageFor = (
  coverage: Coverage,
  cutoffId: string,
  data: Effect.Success<ReturnType<typeof snapshot>>
) => {
  const { telemetry, fencedAtMs, capturedAtMs } = data;
  const { firstBucket, intervalDays, pool } = coverage;
  const end = bucketTime(fencedAtMs);
  const retained =
    Math.ceil((fencedAtMs - intervalDays * day) / quarter) * quarter;
  const start = Math.max(firstBucket, retained);
  const seals = new Set(telemetry.seals.map((row) => row.bucket));
  if (
    start >= end ||
    telemetry.seals.some((row) => row.bucket < firstBucket) ||
    telemetry.deliveries.some(
      (row) =>
        row.bucket < firstBucket ||
        (row.bucket < end && row.state !== "recorded")
    )
  ) {
    throw unavailable();
  }
  for (let at = start; at < end; at += quarter) {
    if (!seals.has(at)) {
      throw unavailable();
    }
  }
  return telemetryMessage(
    { scope: telemetryScope(pool), cutoffId, fencedAtMs, capturedAtMs },
    coverage,
    telemetry
  );
};
