import { graceMs, releasedWeek, weekMs } from "@iii-workers/pools-tools/report";
import { Clock, Data, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";
import { ask, question } from "iii-effect-adapters/questions";

import type { Priced } from "./aggregate.ts";
import { reportDay } from "./calendar.ts";
import { compact } from "./cells.ts";
import { bucketTime, Delivery, quarter, Seal } from "./contracts.ts";
import type { Turn } from "./contracts.ts";
import { estimate } from "./prices.ts";
import type { Cost } from "./prices.ts";
import { acceptsWrite } from "./restart-storage.ts";

export { restartTables } from "./restart-storage.ts";
export type { Cell } from "./cells.ts";

export const day = 86_400_000;
export const toolLifetime = weekMs + 181 * day;

// A bad calendar must not interfere with recording or sealing quarters.
export const usageDay = (bucket: number) => {
  try {
    const range = reportDay(bucket);
    return range.from % quarter === 0 &&
      range.to % quarter === 0 &&
      range.from <= bucket &&
      bucket < range.to
      ? range
      : null;
  } catch {
    return null;
  }
};

export class LedgerError extends Data.TaggedError("LedgerError")<{
  readonly reason: "invalid" | "expired" | "sealed" | "conflict" | "incomplete";
}> {}

// Only bounded domain failures can cross the private storage boundary.
export const restricted = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    privateSql,
    Effect.mapError((failure) =>
      failure instanceof LedgerError
        ? failure
        : new LedgerError({ reason: "incomplete" })
    )
  );

export const tables = Effect.gen(function* inspectTables() {
  const sql = yield* SqlClient.SqlClient;
  const [schema] = yield* sql<{ ready: boolean; leases: boolean }>`SELECT
    to_regclass('pool_leases') IS NOT NULL AS leases,
    to_regclass('ledger_rates') IS NOT NULL AND
    to_regclass('ledger_attempts') IS NOT NULL AND
    to_regclass('ledger_attempt_bucket') IS NOT NULL AND
    to_regclass('ledger_tool_weeks') IS NOT NULL AND
    to_regclass('ledger_intervals') IS NOT NULL AS ready`;
  return schema;
});

export const initialize = Effect.gen(function* initializeLedger() {
  const sql = yield* SqlClient.SqlClient;
  // A restricted writer may start on a provisioned schema without owning its tables.
  if ((yield* tables)?.ready === true) {
    return;
  }
  yield* sql`CREATE TABLE IF NOT EXISTS ledger_rates (
    retrieved bigint PRIMARY KEY, hash text NOT NULL, rates jsonb NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS ledger_attempts (
    delivery uuid PRIMARY KEY, bucket bigint NOT NULL, turn jsonb NOT NULL,
    version bigint, estimate double precision, stale boolean NOT NULL)`;
  yield* sql`CREATE INDEX IF NOT EXISTS ledger_attempt_bucket ON ledger_attempts(bucket)`;
  yield* sql`CREATE TABLE IF NOT EXISTS ledger_intervals (
    bucket bigint PRIMARY KEY, certificate jsonb NOT NULL, cells jsonb NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS ledger_tool_weeks (
    week text PRIMARY KEY, payload text NOT NULL, recorded_at bigint NOT NULL)`;
}).pipe(restricted);

const invalid = () => new LedgerError({ reason: "invalid" });
const decodeDelivery = Schema.decodeUnknownEffect(Delivery, {
  onExcessProperty: "error",
});
const decodeSeal = Schema.decodeUnknownEffect(Seal, {
  onExcessProperty: "error",
});

export const validate = (value: Delivery) =>
  Effect.gen(function* validateDelivery() {
    const delivery = yield* decodeDelivery(value).pipe(
      Effect.mapError(invalid)
    );
    const { input, cacheRead, cacheWrite } = delivery.turn;
    if (input !== null && (cacheRead ?? 0) + (cacheWrite ?? 0) > input) {
      return yield* invalid();
    }
    return delivery;
  });

// The writer and maintenance worker can have different local clocks. Read
// the same database clock after locking, even inside an older transaction.
export const databaseClock = question(
  (sql) => sql`SELECT
    floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS millis`,
  Schema.Struct({ millis: Schema.Finite }),
  ([row]) =>
    row && Number.isSafeInteger(row.millis)
      ? Effect.succeed(row.millis)
      : Effect.fail(new LedgerError({ reason: "incomplete" }))
);
export const retentionTime = ask(databaseClock);

type Observe = (millis: number) => undefined;

// Lock the quarter first so queued writers do not hold up retention. Negative
// keys cannot be quarters. Share the sweep lock through the read and commit.
const lock = (bucket: number, closing: boolean, observe?: Observe) =>
  Effect.gen(function* lockQuarter() {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    if (bucket > bucketTime(now) - (closing ? quarter : 0)) {
      return yield* invalid();
    }
    yield* sql`SELECT pg_advisory_xact_lock(173045, ${bucket / quarter}::integer)`;
    yield* sql`SELECT pg_advisory_xact_lock_shared(173045, -1)`;
    const databaseNow = yield* retentionTime;
    observe?.(databaseNow);
    if (bucket < databaseNow - 30 * day) {
      return yield* new LedgerError({ reason: "expired" });
    }
  });

interface Price {
  readonly version: string;
  readonly cost: Cost | null;
}

const price = (turn: Turn) =>
  Effect.gen(function* priceAttempt() {
    const sql = yield* SqlClient.SqlClient;
    const key = JSON.stringify([turn.provider, turn.model]);
    const [row] =
      yield* sql<Price>`SELECT retrieved::text AS version, rates -> ${key}::text AS cost
    FROM ledger_rates WHERE retrieved <= ${turn.bucket} ORDER BY retrieved DESC LIMIT 1`;
    return {
      version: row?.version ?? null,
      estimated: estimate(turn, row?.cost ?? null),
      stale: row !== undefined && turn.bucket - Number(row.version) > 2 * day,
    };
  });

const write = (value: Delivery, observe?: Observe) =>
  Effect.gen(function* writeAttempt() {
    const { deliveryId, turn } = yield* validate(value);
    yield* lock(turn.bucket, false, observe);
    const sql = yield* SqlClient.SqlClient;
    const body = JSON.stringify(turn);
    const [prior] = yield* sql<{
      same: boolean;
    }>`SELECT turn = ${body}::jsonb AS same
    FROM ledger_attempts WHERE delivery=${deliveryId}`;
    if (prior) {
      if (!prior.same) {
        return yield* new LedgerError({ reason: "conflict" });
      }
      return { duplicate: true };
    }
    const closed =
      yield* sql`SELECT 1 FROM ledger_intervals WHERE bucket=${turn.bucket}`;
    if (closed.length > 0 || !(yield* acceptsWrite(turn.bucket, deliveryId))) {
      return yield* new LedgerError({ reason: "sealed" });
    }
    const { version, estimated, stale } = yield* price(turn);
    const inserted =
      yield* sql`INSERT INTO ledger_attempts(delivery,bucket,turn,version,estimate,stale)
    VALUES (${deliveryId},${turn.bucket},${body}::jsonb,${version},${estimated},${stale})
    ON CONFLICT DO NOTHING RETURNING 1`;
    if (!inserted.length) {
      return yield* new LedgerError({ reason: "conflict" });
    }
    return { duplicate: false };
  });

const close = (input: Seal, observe?: Observe) =>
  Effect.gen(function* sealInterval() {
    const decoded = yield* decodeSeal(input).pipe(Effect.mapError(invalid));
    const { bucket } = decoded;
    if (
      (decoded.poolDaySafe === true && decoded.witnessVersion !== 1) ||
      (decoded.poolDaySafe !== undefined &&
        usageDay(bucket)?.to !== bucket + quarter)
    ) {
      return yield* invalid();
    }
    const certificate = JSON.stringify({
      ...decoded,
      teams: [...new Set(decoded.teams)].toSorted(),
      cells: (decoded.cells ?? []).toSorted((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      ),
      segments: decoded.segments ?? false,
    });
    yield* lock(bucket, true, observe);
    const sql = yield* SqlClient.SqlClient;
    const [prior] = yield* sql<{
      same: boolean;
    }>`SELECT certificate = ${certificate}::jsonb AS same
    FROM ledger_intervals WHERE bucket=${bucket}`;
    if (prior) {
      if (!prior.same) {
        return yield* new LedgerError({ reason: "conflict" });
      }
      return { duplicate: true };
    }
    if (!(yield* acceptsWrite(bucket))) {
      return yield* new LedgerError({ reason: "sealed" });
    }
    // Use only the version pinned at ingestion. Extract each provider/model price
    // once from the large catalog, even if many attempts used the same model.
    // The JSON string values form the same compact array key as JSON.stringify.
    const rows = yield* sql<Priced>`
      WITH attempts AS MATERIALIZED (
        SELECT turn,estimate,stale,version,
          format('[%s,%s]',turn->'provider',turn->'model') AS model_key
        FROM ledger_attempts WHERE bucket=${bucket}
      ), prices AS MATERIALIZED (
        SELECT version,model_key,rates->model_key AS cost
        FROM (SELECT DISTINCT version,model_key FROM attempts WHERE estimate IS NOT NULL) needed
        JOIN ledger_rates ON retrieved=version
      )
      SELECT turn,estimate,stale,cost FROM attempts
      LEFT JOIN prices USING (version,model_key)`;
    const cells = compact(rows);
    if (cells.some((cell) => !Number.isSafeInteger(cell.measuredTokens))) {
      return yield* invalid();
    }
    yield* sql`INSERT INTO ledger_intervals(bucket,certificate,cells)
    VALUES (${bucket},${certificate}::jsonb,${JSON.stringify(cells)}::jsonb)`;
    return { duplicate: false };
  });

// The database clock can advance while a writer waits for either lock.
// Report that observation even if the transaction later rolls back.
export const ingestion = (observe?: Observe) => ({
  record: (input: Delivery) =>
    SqlClient.SqlClient.use((sql) =>
      sql.withTransaction(write(input, observe))
    ).pipe(restricted),
  seal: (input: Seal) =>
    SqlClient.SqlClient.use((sql) =>
      sql.withTransaction(close(input, observe))
    ).pipe(restricted),
});

export const { record, seal } = ingestion();

// The week is the receipt in this pool's database. Compare the winner's
// exact bytes in a fresh statement after a concurrent insert commits.
export const recordToolWeek = (input: {
  readonly week: string;
  readonly payload: string;
}) =>
  SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.gen(function* storeWeek() {
        const { week, payload } = input;
        if (!releasedWeek(week, payload)) {
          return yield* invalid();
        }
        yield* sql`SELECT pg_advisory_xact_lock_shared(173045, -1)`;
        const now = yield* retentionTime;
        const start = Date.parse(`${week}T00:00:00Z`);
        if (now < start + weekMs + graceMs) {
          return yield* invalid();
        }
        if (now > start + toolLifetime) {
          return yield* new LedgerError({ reason: "expired" });
        }
        const inserted =
          yield* sql`INSERT INTO ledger_tool_weeks(week,payload,recorded_at)
          VALUES (${week},${payload},${now}) ON CONFLICT (week) DO NOTHING RETURNING 1`;
        if (inserted.length === 1) {
          return { duplicate: false };
        }
        const [prior] = yield* sql<{
          payload: string;
        }>`SELECT payload FROM ledger_tool_weeks WHERE week=${week}`;
        if (!prior) {
          return yield* new LedgerError({ reason: "incomplete" });
        }
        if (prior.payload !== payload) {
          return yield* new LedgerError({ reason: "conflict" });
        }
        return { duplicate: true };
      })
    )
  ).pipe(
    restricted,
    Effect.tapError(({ reason }) =>
      reason === "conflict"
        ? Effect.logWarning("Ledger refused a conflicting tool week")
        : Effect.void
    )
  );
