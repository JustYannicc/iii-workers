import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

// One destination per pool database. The following statement needs a fresh
// READ COMMITTED snapshot after any competing claim or acknowledgment commits.
export const lockDestination = Effect.gen(function* lockDeliveryGate() {
  const sql = yield* SqlClient.SqlClient;
  if (Option.isNone(yield* Effect.serviceOption(sql.transactionService))) {
    return yield* Effect.die(new Error("Delivery requires a transaction"));
  }
  const gates =
    yield* sql`UPDATE watch_delivery_gate SET blocked_until = blocked_until
    WHERE singleton = 1 RETURNING blocked_until`;
  return yield* Schema.decodeUnknownEffect(
    Schema.Tuple([
      Schema.Struct({
        blocked_until: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      }),
    ])
  )(gates).pipe(Effect.map(([gate]) => gate.blocked_until));
});

const migrate = Effect.gen(function* createGate() {
  const sql = yield* SqlClient.SqlClient;
  // A surviving table, even an empty one, rules out a first migration.
  const existing = yield* sql.onDialectOrElse({
    pg: () =>
      sql`SELECT 1 FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname IN ('watch_migrations', 'watch_delivery_gate')`,
    orElse: () =>
      sql`SELECT 1 FROM sqlite_master WHERE name IN ('watch_migrations', 'watch_delivery_gate')`,
  });
  if (existing.length === 0) {
    yield* sql`CREATE TABLE watch_migrations (version TEXT PRIMARY KEY)`;
    yield* sql`INSERT INTO watch_migrations (version) VALUES ('delivery_gate')`;
    yield* sql`CREATE TABLE watch_delivery_gate (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      blocked_until DOUBLE PRECISION NOT NULL CHECK (blocked_until >= 0)
    )`;
    yield* sql`INSERT INTO watch_delivery_gate (singleton, blocked_until) VALUES (1, 0)`;
  } else if (existing.length !== 2) {
    return yield* Effect.die(new Error("Incomplete delivery migration"));
  }
  const marker =
    yield* sql`SELECT 1 FROM watch_migrations WHERE version = 'delivery_gate'`;
  if (marker.length !== 1) {
    return yield* Effect.die(new Error("Missing delivery migration marker"));
  }
  yield* lockDestination;
});

export const initializeGate = Effect.gen(function* ensureGate() {
  const sql = yield* SqlClient.SqlClient;
  yield* Option.isSome(yield* Effect.serviceOption(sql.transactionService))
    ? migrate
    : sql.withTransaction(migrate);
});

// A transport may supply an integer delay in milliseconds. A malformed
// hint holds the destination for a minute. Ordinary retries have no hint.
export const delayFor = (requested: number | undefined) => {
  if (requested === undefined) {
    return 0;
  }
  return Number.isSafeInteger(requested) && requested > 0
    ? Math.min(requested, 86_400_000)
    : 60_000;
};
