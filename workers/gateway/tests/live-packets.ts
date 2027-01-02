// Run from live-usage.ts on its disposable PostgreSQL instance, in a database of
// its own. Statements that travel together still take a snapshot each: whoever
// waits for a lock in the middle of a packet sees what was saved meanwhile in
// the statements behind it. One session in memory cannot show that.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Deferred, Effect, Fiber, Redacted, Result, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import {
  acquire,
  check,
  createLeaseTable,
  fencedWith,
} from "iii-effect-adapters/generation";
import { ask, both, question, statement } from "iii-effect-adapters/questions";
import { bucketTime, quarter } from "ledger/contracts";
import { retentionTime } from "ledger/ingest";

import { store } from "../../access/src/store.ts";
import type { Policy } from "../../access/src/trust.ts";
import { makeStore } from "../src/routing/store.ts";
import { openOutbox } from "../src/team/outbox.ts";

const ttl = 60_000;
const somebodyWaits = (what: string) =>
  SqlClient.SqlClient.use((sql) =>
    waitFor(
      what,
      sql`SELECT 1 FROM pg_locks l WHERE NOT l.granted
        AND pg_backend_pid() = ANY(pg_blocking_pids(l.pid))`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie
      ),
      { within: 5000 }
    )
  );

/** `first` holds its lock until `second` waits for it, then saves. */
const behind = <A, E, B, E2>(
  what: string,
  first: Effect.Effect<A, E, SqlClient.SqlClient>,
  second: Effect.Effect<B, E2, SqlClient.SqlClient>
) =>
  Effect.gen(function* holdAndSave() {
    const sql = yield* SqlClient.SqlClient;
    const held = yield* Deferred.make<undefined>();
    const waiting = yield* Effect.forkChild(
      Deferred.await(held).pipe(Effect.andThen(Effect.result(second)))
    );
    yield* sql.withTransaction(
      first.pipe(
        Effect.andThen(Deferred.succeed(held, undefined)),
        Effect.andThen(somebodyWaits(what))
      )
    );
    return yield* Fiber.join(waiting);
  });

const isolation = Effect.gen(function* proveIsolation() {
  const token = yield* acquire(randomUUID(), randomUUID(), ttl);
  const level = yield* fencedWith(
    token,
    question(
      (sql) => sql`SELECT current_setting('transaction_isolation') AS level`,
      Schema.Struct({ level: Schema.String }),
      ([row]) => Effect.succeed(row?.level)
    ),
    (answer) => answer.pipe(Effect.map((value) => ({ value })))
  );
  assert.equal(level, "read committed");
  console.log("PASS a fenced transaction runs at READ COMMITTED");
});

const ticket = () => ({
  id: randomUUID(),
  provider: "lab",
  model: "tiny",
  peakStreams: 1,
});

const closedQuarter = Effect.gen(function* proveQuarter() {
  const sql = yield* SqlClient.SqlClient;
  const token = yield* acquire("example", randomUUID(), ttl);
  const outbox = yield* openOutbox(token);
  const bucket = bucketTime(yield* retentionTime);
  // The statements alone, as the booking sends them.
  const look = sql.withTransaction(
    ask(
      both(
        statement(
          (client) =>
            client`SELECT pg_advisory_xact_lock(173046, ${bucket / quarter}::integer)`
        ),
        question(
          (client) =>
            client`SELECT 1 FROM ledger_intervals WHERE bucket=${bucket}`,
          Schema.Unknown,
          (rows) => Effect.succeed(rows.length)
        )
      )
    )
  );
  const close = Effect.andThen(
    sql`SELECT pg_advisory_xact_lock(173046, ${bucket / quarter}::integer)`,
    sql`INSERT INTO ledger_intervals VALUES (${bucket},'{}'::jsonb,'[]'::jsonb)`
  );
  const seen = yield* behind("the quarter's lock", close, look);
  assert.ok(Result.isSuccess(seen));
  assert.equal(seen.success[1], 1);
  yield* sql`DELETE FROM ledger_intervals`;
  // And the booking itself: a quarter closed while it waited takes nothing.
  const begun = yield* behind(
    "the booking",
    close,
    sql.withTransaction(outbox.begin(ticket(), "blue", randomUUID(), 0))
  );
  // Only at the very end of a quarter could the next one have taken it.
  if (bucketTime(yield* retentionTime) === bucket) {
    assert.ok(Result.isFailure(begun));
    assert.deepEqual(yield* sql`SELECT 1 FROM gateway_outbox`, []);
  }
  console.log("PASS a booking that waited for the quarter sees it closed");
});

const routeState = Effect.gen(function* proveRoute() {
  const sql = yield* SqlClient.SqlClient;
  const pool = randomUUID();
  const token = yield* acquire(pool, randomUUID(), ttl);
  const routes = makeStore({
    pool,
    generation: token.generation,
    check: check(token),
    lease: token,
    key: Redacted.make(randomUUID()),
    inventory: Effect.succeed([]),
    maxAgeMs: 60_000,
    maxQueue: 1,
    maxWaitMs: 1000,
    pinMs: 60_000,
  });
  yield* routes.initialize;
  const revision = yield* behind(
    "the route state",
    sql`UPDATE gateway_route_state
      SET body=jsonb_set(body::jsonb,'{revision}','7')::text WHERE pool=${pool}`,
    routes.inspect((state) => Effect.succeed(state.revision))
  );
  assert.ok(Result.isSuccess(revision));
  assert.equal(revision.success, 7);
  const written = yield* behind(
    "the route state's next write",
    sql`UPDATE gateway_route_state
      SET body=jsonb_set(body::jsonb,'{revision}','8')::text WHERE pool=${pool}`,
    routes.update((state) =>
      Effect.succeed([
        { ...state, revision: state.revision + 1 },
        undefined,
      ] as const)
    )
  );
  assert.ok(Result.isSuccess(written));
  assert.equal(
    yield* routes.current.pipe(Effect.map((state) => state.revision)),
    9
  );
  console.log(
    "PASS a decision that waited for the route state reads the new one"
  );
});

const policy: Policy = {
  issuer: "https://example.org",
  clientId: "client",
  deviceEndpoint: "https://example.org/device",
  tokenEndpoint: "https://example.org/token",
  jwksUri: "https://example.org/jwks",
  verificationOrigin: "https://example.org",
  acr: "test",
  teams: [{ group: "group-a", team: "team-a" }],
  admins: [],
  toolsOnly: [],
  entitlements: [],
  maxConcurrent: 1,
  staticPerMinute: 10,
};
const directory = Effect.gen(function* proveDirectory() {
  const sql = yield* SqlClient.SqlClient;
  const token = yield* acquire(randomUUID(), randomUUID(), ttl);
  const people = store(policy, check(token));
  yield* people.initialize;
  const revision = yield* behind(
    "the directory",
    sql`UPDATE access_directory
      SET document=jsonb_set(document::jsonb,'{revision}','41')::text WHERE singleton`,
    people.transact(({ state }) => state.revision, "read")
  );
  assert.ok(Result.isSuccess(revision));
  assert.equal(revision.success, 41);
  console.log(
    "PASS a key check that waited for the directory reads the new one"
  );
});

export const provePackets = async (connection: {
  readonly host: string;
  readonly password: Redacted.Redacted;
  readonly port: number;
  readonly username: string;
}) => {
  const database = `packets_${randomUUID().replaceAll("-", "")}`;
  await Effect.runPromise(
    SqlClient.SqlClient.use(
      (sql) => sql`CREATE DATABASE ${sql(database)}`
    ).pipe(
      Effect.provide(PgClient.layer({ ...connection, database: "postgres" }))
    )
  );
  await Effect.runPromise(
    Effect.gen(function* proveAll() {
      yield* createLeaseTable;
      yield* isolation;
      yield* closedQuarter;
      yield* routeState;
      yield* directory;
    }).pipe(Effect.provide(PgClient.layer({ ...connection, database })))
  );
};
