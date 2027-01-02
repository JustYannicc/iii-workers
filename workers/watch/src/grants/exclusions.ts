// What routing must not use while a grant attempt is open, and what an operator may see of it.
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  answering,
  ask,
  both,
  named,
  question,
} from "iii-effect-adapters/questions";

import {
  GrantUnavailable,
  heldGeneration,
  locate,
  place,
  readCommitted,
  refuse,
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
  ask(grantQuestions(lease)).pipe(
    Effect.withTracerEnabled(false),
    Effect.mapError((failure) =>
      failure instanceof GrantUnavailable
        ? failure
        : new GrantUnavailable({ reason: "store" })
    )
  );

/** The same as questions that travel behind the lock of the route state's row. Keep
 * them: they remember where the store was. Reading the answer leaves the mark. */
export const grantQuestions = ({
  generation,
  pool,
}: Pick<GrantLease, "pool" | "generation">) => {
  const readStore = (schema: string) => {
    const table = (sql: SqlClient.SqlClient) =>
      sql`${sql.literal(schema)}.watch_grant_attempts`;
    const marks = (sql: SqlClient.SqlClient) =>
      sql`${sql.literal(schema)}.watch_grant_feed`;
    const owners = question(
      (sql) => sql`SELECT
      EXISTS (SELECT 1 FROM ${table(sql)}
        WHERE pool = ${pool} AND generation > ${generation}) AS newer,
      EXISTS (SELECT 1 FROM ${table(sql)}
        WHERE pool IS NULL AND state IN ${active(sql)}) AS orphaned`,
      Schema.Struct({ newer: Schema.Boolean, orphaned: Schema.Boolean }),
      ([found]) => {
        if (found?.newer !== false) {
          return refuse("lease");
        }
        return found.orphaned ? refuse("store") : Effect.void;
      }
    );
    // Leave this generation's mark, once: drains refuse until a router of theirs read this feed.
    const mark = question(
      (sql) => sql`SELECT generation::text AS generation
      FROM ${marks(sql)} WHERE pool = ${pool}`,
      Schema.Struct({ generation: Schema.String }),
      ([row]) =>
        Effect.gen(function* leaveMark() {
          const marked = row === undefined ? undefined : Number(row.generation);
          if (marked !== undefined && marked > generation) {
            return yield* refuse("lease");
          }
          if (marked !== generation) {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`INSERT INTO ${marks(sql)} AS mark (pool, generation)
        VALUES (${pool}, ${generation})
        ON CONFLICT (pool) DO UPDATE SET generation = excluded.generation
        WHERE mark.generation < excluded.generation`;
          }
        })
    );
    const slots = question(
      (sql) => sql`SELECT DISTINCT account_id FROM ${table(sql)}
      WHERE pool = ${pool} AND state IN ${active(sql)}`,
      Schema.Struct({ account_id: Schema.String }),
      (rows) =>
        Effect.succeed(
          rows.map(({ account_id }): Slot => ({
            account: account_id,
            provider: anyProvider,
          }))
        )
    );
    return both(owners, both(mark, slots));
  };
  return answering(
    both(
      both(readCommitted, heldGeneration({ generation, pool })),
      named(place("locked"), readStore)
    ),
    ([, [, [, slots]]]) => slots
  );
};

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
