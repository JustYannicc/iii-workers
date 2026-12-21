import { Clock, Effect, Schedule, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { SqlClient } from "effect/sql";
import { LeaseLost, lookup } from "iii-effect-adapters/generation";

import {
  day,
  LedgerError,
  retentionTime,
  restartTables,
  tables,
  toolLifetime,
} from "./ingest.ts";
import { snapshot } from "./prices.ts";

// Compose may start this process before the gateway. Only the initial
// read can wait. Once bound, a different generation cannot take its place.
export const startupGeneration = (pool: string, task: string) =>
  Effect.gen(function* bindOwner() {
    const schema = yield* tables;
    if (schema?.ready !== true || !schema.leases) {
      return yield* new LeaseLost();
    }
    return yield* lookup(pool, task);
  }).pipe(
    Effect.retry({
      schedule: Schedule.spaced("1 second"),
      while: (failure) => failure._tag === "LeaseLost",
    }),
    Effect.timeout("2 minutes")
  );

const prune = (intervalDays: number) =>
  Effect.gen(function* removeExpired() {
    if (
      !Number.isInteger(intervalDays) ||
      intervalDays < 30 ||
      intervalDays > 366
    ) {
      return yield* new LedgerError({ reason: "invalid" });
    }
    const sql = yield* SqlClient.SqlClient;
    // Record and seal hold the shared side until their transactions finish.
    yield* sql`SELECT pg_advisory_xact_lock(173045, -1)`;
    const now = yield* retentionTime;
    const restart = yield* restartTables;
    if (restart === "invalid") {
      return yield* new LedgerError({ reason: "incomplete" });
    }
    yield* sql`DELETE FROM ledger_attempts WHERE bucket < ${now - 30 * day}`;
    if (restart === "ready") {
      // A pending range past its original receipt deadline can never become
      // final. Remove its reserved loss slots while keeping the range as a
      // tombstone until its last quarter leaves interval retention. This
      // prevents a later database-clock rollback from making empty admission
      // and attempt tables look reconciled.
      yield* sql`DELETE FROM ledger_usage_losses AS loss
        USING gateway_usage_ranges AS range
        WHERE loss.generation = range.generation AND loss.opening = range.opening
          AND range.finalized_at IS NULL
          AND range.first_bucket < ${now - 30 * day}`;
      yield* sql`DELETE FROM gateway_usage_admissions WHERE bucket < ${now - 30 * day}`;
      yield* sql`DELETE FROM ledger_usage_losses WHERE bucket < ${now - intervalDays * day}`;
      yield* sql`DELETE FROM gateway_usage_ranges
        WHERE through_bucket < ${now - intervalDays * day}`;
    }
    yield* sql`DELETE FROM ledger_intervals WHERE bucket < ${now - intervalDays * day}`;
    // Monday at exactly the cutoff is still covered by a signed capture.
    const through = new Date(now - toolLifetime - 1).toISOString().slice(0, 10);
    yield* sql`DELETE FROM ledger_tool_weeks WHERE week <= ${through}`;
    // Preserve the preceding version for late attempts, even during a prolonged outage.
    yield* sql`DELETE FROM ledger_rates WHERE retrieved < (
    SELECT MAX(retrieved) FROM ledger_rates WHERE retrieved < ${now - intervalDays * day})`;
    const recent =
      yield* sql`SELECT 1 FROM ledger_rates WHERE retrieved > ${now - day} LIMIT 1`;
    return recent.length === 0;
  });

export const sweep = (intervalDays: number) =>
  SqlClient.SqlClient.use((sql) => sql.withTransaction(prune(intervalDays)));

const unavailable = () => new LedgerError({ reason: "incomplete" });

export const fetchPrices = Effect.gen(function* retrievePublicPrices() {
  const response = yield* HttpClient.get("https://models.dev/api.json");
  if (response.status !== 200) {
    return yield* unavailable();
  }
  let bytes = 0;
  const body = yield* response.stream.pipe(
    Stream.tap((chunk) => {
      bytes += chunk.byteLength;
      return bytes > 16 * 1024 * 1024
        ? Effect.fail(unavailable())
        : Effect.void;
    }),
    Stream.decodeText(),
    Stream.mkString
  );
  const retrieved = yield* Clock.currentTimeMillis;
  const prices = yield* Effect.try({
    try: () => snapshot(body, process.env.LEDGER_RATE_PROVIDERS),
    catch: unavailable,
  });
  return { retrieved, ...prices };
}).pipe(
  Effect.provideService(FetchHttpClient.RequestInit, {
    redirect: "error",
    credentials: "omit",
  }),
  Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
  Effect.timeout("30 seconds"),
  Effect.mapError(unavailable)
);

export const pricesWhenDue = (due: boolean, pricing: string) => {
  if (pricing === "offline" || !due) {
    return Effect.succeed(null);
  }
  return pricing === "online"
    ? fetchPrices
    : Effect.fail(new LedgerError({ reason: "invalid" }));
};

// A signed capture holds (173045, -1) exclusively from before its snapshot
// until after it commits. Taking the shared side here makes a price write wait
// for the capture, as record and seal do, instead of committing unseen.
export const savePrices = (prices: Effect.Success<typeof fetchPrices>) =>
  SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.gen(function* storeVersion() {
        yield* sql`SELECT pg_advisory_xact_lock_shared(173045, -1)`;
        yield* sql`INSERT INTO ledger_rates(retrieved,hash,rates)
        VALUES (${prices.retrieved},${prices.hash},${JSON.stringify(prices.rates)}::jsonb)
        ON CONFLICT DO NOTHING`;
      })
    )
  );
