// What routing must not use while a grant attempt is open, and what an operator may see of it.
import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import {
  GrantUnavailable,
  locate,
  refuse,
  requireGeneration,
} from "./fence.ts";
import type { GrantLease } from "./fence.ts";
import { ACTIVE_STATES } from "./store.ts";
import type { GrantAttemptState } from "./store.ts";

/** Routing's slot. An exclusion whose provider is `*` blocks its account on every provider. */
export interface Slot {
  readonly provider: string;
  readonly account: string;
}

const anyProvider = "*";

const active = (sql: SqlClient.SqlClient) => sql.in(ACTIVE_STATES);

/**
 * The router's `grantExclusions` source for this store: `{ provider: "*", account }` for every
 * account with an attempt in an active state (draining, prepared, started,
 * pending_reconciliation, uncertain, quarantined). It runs inside the router's transaction,
 * after its lease check and the route state's row lock, and reads this table beside that route
 * state. It refuses, closing admission, when the table is missing, shadowed or behind row
 * security, when the transaction is not READ COMMITTED or holds no route-state lock, when the
 * lease row is not this generation's, when a newer generation wrote a row, and when an active
 * row from before owners were recorded has no pool. The first read of each generation records
 * that generation in `watch_grant_feed`, inside the router's transaction: a drain refuses until
 * a router of its own generation has read this feed, since only then do draining rows keep
 * admissions off the account.
 */
export const watchExclusions = (
  lease: Pick<GrantLease, "pool" | "generation">
) =>
  Effect.gen(function* readExclusions() {
    const sql = yield* SqlClient.SqlClient;
    const [level] = yield* sql<{
      level: string;
    }>`SELECT pg_catalog.current_setting('transaction_isolation') AS level`;
    if (level?.level !== "read committed") {
      return yield* refuse("store");
    }
    yield* requireGeneration(lease);
    const schema = yield* locate("locked");
    const table = sql`${sql.literal(schema)}.watch_grant_attempts`;
    const [owners] = yield* sql<{ newer: boolean; orphaned: boolean }>`SELECT
      EXISTS (SELECT 1 FROM ${table}
        WHERE pool = ${lease.pool} AND generation > ${lease.generation}) AS newer,
      EXISTS (SELECT 1 FROM ${table}
        WHERE pool IS NULL AND state IN ${active(sql)}) AS orphaned`;
    if (owners?.newer !== false) {
      return yield* refuse("lease");
    }
    if (owners.orphaned) {
      return yield* refuse("store");
    }
    // Leave this generation's mark, once: drains refuse until a router of theirs read this feed.
    const marks = sql`${sql.literal(schema)}.watch_grant_feed`;
    const [mark] = yield* sql<{
      generation: string;
    }>`SELECT generation::text AS generation
      FROM ${marks} WHERE pool = ${lease.pool}`;
    const marked = mark === undefined ? undefined : Number(mark.generation);
    if (marked !== undefined && marked > lease.generation) {
      return yield* refuse("lease");
    }
    if (marked !== lease.generation) {
      yield* sql`INSERT INTO ${marks} AS mark (pool, generation)
        VALUES (${lease.pool}, ${lease.generation})
        ON CONFLICT (pool) DO UPDATE SET generation = excluded.generation
        WHERE mark.generation < excluded.generation`;
    }
    const rows = yield* sql<{
      account_id: string;
    }>`SELECT DISTINCT account_id FROM ${table}
      WHERE pool = ${lease.pool} AND state IN ${active(sql)}`;
    return rows.map(({ account_id }): Slot => ({
      account: account_id,
      provider: anyProvider,
    }));
  }).pipe(
    Effect.withTracerEnabled(false),
    Effect.mapError((failure) =>
      failure instanceof GrantUnavailable
        ? failure
        : new GrantUnavailable({ reason: "store" })
    )
  );

export interface GrantPhase {
  readonly slot: string;
  readonly phase: GrantAttemptState;
}

/**
 * The operator's view of open attempts: slot and phase only, with no grant id, provider, time or
 * count. It is for an operator, never for an engine function or a log: read repeatedly, a slot
 * turning from `draining` to `prepared` (or `abandoned`) says when its last live request ended.
 */
export const grantPhases = (pool: string) =>
  Effect.gen(function* readPhases() {
    const sql = yield* SqlClient.SqlClient;
    const schema = yield* locate("beside");
    const rows = yield* sql<{ slot: string; phase: GrantAttemptState }>`
      SELECT DISTINCT account_id AS slot, state AS phase
      FROM ${sql.literal(schema)}.watch_grant_attempts
      WHERE (pool = ${pool} OR pool IS NULL) AND state IN ${active(sql)}
      ORDER BY slot, phase`;
    return rows.map(({ slot, phase }): GrantPhase => ({ phase, slot }));
  }).pipe(
    Effect.withTracerEnabled(false),
    Effect.mapError(() => new GrantUnavailable({ reason: "store" }))
  );

// An observation checks the feed mark in its read-only snapshot. It cannot
// establish the mark or authorize admission. Refuse a truncated result.
export const observedGrantExclusions = ({ pool, generation }: GrantLease) =>
  Effect.gen(function* observeGrants() {
    const sql = yield* SqlClient.SqlClient;
    const schema = yield* locate("beside");
    const attempts = sql`${sql.literal(schema)}.watch_grant_attempts`;
    const [feed, duplicate] = yield* sql<{ valid: boolean }>`
      SELECT generation=${generation} AND NOT EXISTS (SELECT 1 FROM ${attempts}
        WHERE (pool IS NULL AND state IN ${active(sql)}) OR (pool=${pool} AND generation>${generation})) AS valid
      FROM ${sql.literal(schema)}.watch_grant_feed WHERE pool=${pool} LIMIT 2`;
    if (feed?.valid !== true || duplicate) {
      return yield* refuse("store");
    }
    const rows = yield* sql<{ slot: string | null }>`SELECT DISTINCT
      CASE WHEN octet_length(account_id) <= 128 THEN account_id END AS slot
      FROM ${attempts} WHERE pool=${pool} AND state IN ${active(sql)} LIMIT 513`;
    if (rows.length > 512) {
      return yield* refuse("store");
    }
    const slots: string[] = [];
    for (const { slot } of rows) {
      if (slot === null) {
        return yield* refuse("store");
      }
      slots.push(slot);
    }
    return slots;
  });
