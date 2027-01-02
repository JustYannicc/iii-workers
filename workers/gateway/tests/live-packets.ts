// Run from live-usage.ts on its disposable PostgreSQL instance, in a database of
// its own. Statements that travel together still take a snapshot each: whoever
// waits for a lock in the middle of a packet sees what was saved meanwhile in
// the statements behind it. One session in memory cannot show that.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import {
  Clock,
  Deferred,
  Effect,
  Fiber,
  Redacted,
  Result,
  Schema,
} from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import {
  acquire,
  check,
  createLeaseTable,
  fencedWith,
} from "iii-effect-adapters/generation";
import {
  ask,
  both,
  nothing,
  question,
  statement,
} from "iii-effect-adapters/questions";
import { bucketTime, quarter } from "ledger/contracts";
import { retentionTime } from "ledger/ingest";

import { store } from "../../access/src/store.ts";
import type { Policy } from "../../access/src/trust.ts";
import {
  accountAudit,
  unresolvedAccounts,
} from "../src/proxy/account-audit.ts";
import { liveHolds } from "../src/routing/drain.ts";
import { makeStore } from "../src/routing/store.ts";
import { transactionWith } from "../src/routing/transaction.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { InvalidAttempt } from "../src/team/usage-turn.ts";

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

// A clock that stands still: no quarter can end in the middle of the proof.
const stopClock = Effect.gen(function* fixture() {
  const sql = yield* SqlClient.SqlClient;
  const middle = bucketTime(yield* retentionTime) + quarter / 2;
  yield* sql`CREATE SCHEMA fixture`;
  yield* sql`CREATE TABLE fixture.instant AS SELECT ${middle}::bigint AS millis`;
  yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
  return middle;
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
  const booked = ticket();
  // As routing does it, so the booking goes out with the last lease check.
  const book = transactionWith(
    { ...token, check: check(token), lease: token },
    nothing,
    () =>
      outbox
        .begin(booked, "blue", "caller", 0)
        .pipe(Effect.map((value) => ({ value })))
  );
  const begun = yield* behind("the booking", close, book);
  assert.ok(Result.isFailure(begun));
  assert.ok(begun.failure instanceof InvalidAttempt, "refused for the quarter");
  assert.deepEqual(yield* sql`SELECT 1 FROM gateway_outbox`, []);
  // The same booking goes through once the quarter is open again.
  yield* sql`DELETE FROM ledger_intervals`;
  yield* book;
  assert.equal((yield* sql`SELECT 1 FROM gateway_outbox`).length, 1);
  console.log("PASS a booking that waited for the quarter sees it closed");
});

const routeState = Effect.gen(function* proveRoute() {
  const sql = yield* SqlClient.SqlClient;
  const pool = randomUUID();
  const token = yield* acquire(pool, randomUUID(), ttl);
  const options = {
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
  };
  const routes = makeStore(options);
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
  // Whoever holds the row may also take an account out. The journal is asked
  // behind the lock, in a packet of its own, and has to show it.
  yield* accountAudit(token, {
    accounts: ["one"],
    drainMs: 1000,
    liveHolds,
  });
  const journal = ask(unresolvedAccounts({ pool }));
  // The first time nobody knows where the journal is, the second time it's a guess.
  for (const account of ["one", "two"]) {
    const seen = yield* behind(
      `the route state, for ${account}`,
      sql`SELECT 1 FROM gateway_route_state WHERE pool=${pool} FOR UPDATE`.pipe(
        Effect.andThen(
          sql`INSERT INTO pool_account_audit (id, pool, generation, account, operation)
            VALUES (${randomUUID()}::uuid, ${pool}, ${token.generation}, ${account}, 'account.retire')`
        )
      ),
      routes.inspect(() => journal)
    );
    assert.ok(Result.isSuccess(seen));
    assert.ok(seen.success.some((slot) => slot.account === account));
  }
  console.log(
    "PASS a decision that waited for the route state reads the new one"
  );
  console.log("PASS and it sees an account that was taken out meanwhile");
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
  const before = yield* people.transact((tx) => tx.directoryInstance, "read");
  const revision = yield* behind(
    "the directory",
    sql`UPDATE access_directory
      SET document=jsonb_set(document::jsonb,'{revision}','41')::text WHERE singleton`,
    people.transact(
      ({ directoryInstance, state }) => ({
        directoryInstance,
        revision: state.revision,
      }),
      "read"
    )
  );
  assert.ok(Result.isSuccess(revision));
  assert.equal(revision.success.revision, 41);
  // The version is the new row's as well, so evidence from before counts no more.
  assert.notEqual(revision.success.directoryInstance, before);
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
  const inside = { ...connection, database };
  const middle = await Effect.runPromise(
    Effect.gen(function* proveAll() {
      yield* createLeaseTable;
      yield* isolation;
      yield* routeState;
      yield* directory;
      return yield* stopClock;
    }).pipe(Effect.provide(PgClient.layer(inside)))
  );
  const live = Clock.Clock.defaultValue();
  await Effect.runPromise(
    closedQuarter.pipe(
      Effect.provideService(Clock.Clock, {
        currentTimeNanos: live.currentTimeNanos,
        currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
        monotonicTimeNanos: live.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
        sleep: (duration) => live.sleep(duration),
        currentTimeMillis: Effect.succeed(middle),
        currentTimeMillisUnsafe: () => middle,
      }),
      Effect.provide(
        PgClient.layer({
          ...inside,
          startupParameters: { search_path: "public, fixture, pg_catalog" },
        })
      )
    )
  );
};
