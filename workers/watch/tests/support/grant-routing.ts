// A router-shaped stand-in on PGlite for grant coordination tests: the lease table, a route
// state row each admission and each `liveHolds` call locks FOR UPDATE, and synthetic holds.
// The real router and `liveHolds` live in the gateway; these keep their order (lease, then
// route state, then exclusions) and their refusal of another generation's route state.
import { randomUUID } from "node:crypto";

import type { PGlite } from "@electric-sql/pglite";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  check,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";

import type { GrantDrain, LiveHolds } from "../../src/grants/drain.ts";
import { watchExclusions } from "../../src/grants/exclusions.ts";
import type { GrantLease } from "../../src/grants/fence.ts";
import { migrateGrantStore } from "../../src/grants/store.ts";
import { pgliteClient } from "./pglite.ts";

export class NotThisGeneration extends Schema.TaggedError<NotThisGeneration>()(
  "NotThisGeneration",
  {}
) {}

export const account = "slot-a";
const leaseMs = 60_000;

export interface Routing {
  readonly pool: string;
  readonly lease: () => GrantLease;
  readonly drain: GrantDrain;
  /** How many times `liveHolds` counted. */
  readonly counted: () => number;
  /** A router admission: lease check, route state lock, exclusions, then a hold. */
  readonly admit: (
    slot: string
  ) => Effect.Effect<"admitted" | "capacity", unknown, SqlClient.SqlClient>;
  /** Ends every live hold on a slot. */
  readonly settle: (
    slot: string
  ) => Effect.Effect<void, unknown, SqlClient.SqlClient>;
  /** Releases the lease and takes the next generation, as a replacement router does. Its
   * router reads the exclusions at startup unless `read` is false. */
  readonly takeover: (
    read?: boolean
  ) => Effect.Effect<GrantLease, unknown, SqlClient.SqlClient>;
}

const generationRow = Schema.Struct({ generation: Schema.String });

export const arrangeRouting = (
  options: { readonly migrate?: boolean; readonly initialize?: boolean } = {}
) =>
  Effect.gen(function* arrange() {
    const sql = yield* SqlClient.SqlClient;
    yield* createLeaseTable;
    if (options.migrate !== false) {
      yield* migrateGrantStore;
    }
    yield* sql`CREATE TABLE IF NOT EXISTS gateway_route_state(
      pool text PRIMARY KEY, body text NOT NULL, generation bigint NOT NULL)`;
    yield* sql`CREATE TABLE IF NOT EXISTS test_route_holds(pool text NOT NULL, account text NOT NULL)`;
    const pool = randomUUID();
    let current = yield* acquire(pool, randomUUID(), leaseMs);
    yield* sql`INSERT INTO gateway_route_state(pool, body, generation)
      VALUES (${pool}, '{}', ${current.generation})`;
    let counted = 0;
    // A router's initialize: lease check, the route state's lock, then the exclusion feed.
    const initialize = sql.withTransaction(
      Effect.gen(function* start() {
        yield* check(current);
        yield* sql`SELECT 1 FROM gateway_route_state WHERE pool = ${pool} FOR UPDATE`;
        yield* watchExclusions(current);
      })
    );
    if (options.migrate !== false && options.initialize !== false) {
      yield* initialize;
    }

    const liveHolds: LiveHolds = (token, slot) =>
      Effect.gen(function* countHolds() {
        const [state] = yield* sql<{
          generation: string;
        }>`SELECT generation::text AS generation
          FROM gateway_route_state WHERE pool = ${token.pool} FOR UPDATE`;
        const decoded = Schema.decodeUnknownOption(generationRow)(state);
        if (
          decoded._tag === "None" ||
          Number(decoded.value.generation) !== token.generation
        ) {
          return yield* new NotThisGeneration();
        }
        counted += 1;
        const [row] = yield* sql<{ n: number }>`SELECT count(*)::int AS n
          FROM test_route_holds WHERE pool = ${token.pool} AND account = ${slot}`;
        return row?.n ?? 0;
      });

    const routing: Routing = {
      admit: (slot) =>
        sql.withTransaction(
          Effect.gen(function* admitOne() {
            yield* check(current);
            yield* sql`SELECT 1 FROM gateway_route_state WHERE pool = ${pool} FOR UPDATE`;
            const excluded = yield* watchExclusions(current);
            if (
              excluded.some((s) => s.account === slot && s.provider === "*")
            ) {
              return "capacity" as const;
            }
            yield* sql`INSERT INTO test_route_holds(pool, account) VALUES (${pool}, ${slot})`;
            return "admitted" as const;
          })
        ),
      counted: () => counted,
      drain: {
        accounts: [account, "slot-b"],
        drainMs: 90_000,
        liveHolds,
        journalExclusions: () => Effect.succeed([]),
      },
      lease: () => current,
      pool,
      settle: (slot) =>
        sql`DELETE FROM test_route_holds WHERE pool = ${pool} AND account = ${slot}`.pipe(
          Effect.asVoid
        ),
      takeover: (read = true) =>
        Effect.gen(function* replace() {
          yield* release(current);
          current = yield* acquire(pool, randomUUID(), leaseMs);
          yield* sql`UPDATE gateway_route_state SET generation = ${current.generation}
            WHERE pool = ${pool}`;
          if (read) {
            yield* initialize;
          }
          return current;
        }),
    };
    return routing;
  });

/** Runs a test on its own copy of a started PGlite. */
export const onCopy = async <A, E>(
  template: PGlite,
  effect: Effect.Effect<A, E, SqlClient.SqlClient>
) => {
  const db = await template.clone();
  try {
    return await Effect.runPromise(Effect.provide(effect, pgliteClient(db)));
  } finally {
    await db.close();
  }
};

/** A synthetic decision audit for a drain's input. */
export const drainInput = (
  attemptId: string,
  grantId: string,
  slot = account
) => ({
  accountId: slot,
  attemptId,
  audit: {
    accountId: slot,
    blockedDemandAfter: 0,
    blockedDemandBefore: 1,
    decision: "redeem" as const,
    decisionId: `audit-${attemptId}`,
    expectedBlockedEvents: 0,
    grantId,
    provider: "synthetic-provider",
    reason: "capacity_gap",
    recordedAt: 0,
    redeemAt: 0,
  },
  before: { remainingGrantCount: 1, windows: [] },
  createdAt: 0,
  expected: { remainingGrantCount: 0, windows: [] },
  grantId,
  provider: "synthetic-provider",
});
