// Run from live-usage.ts on its disposable PostgreSQL instance, in a database of
// its own. Many sessions at once: work holds the lease's row, renewals pass it,
// and nobody ends or replaces the lease before that work is through.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Deferred, Effect, Fiber, Result } from "effect";
import type { Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import {
  acquire,
  check,
  createLeaseTable,
  fenced,
  LeaseLost,
  lookup,
  release,
  renew,
  takeOver,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

const ttl = 30_000;
const lostLease = <A, E>(result: Result.Result<A, E>) =>
  Result.isFailure(result) && result.failure instanceof LeaseLost;

/** The lease runs out without anybody else having touched it. */
const runOut = (token: Generation) =>
  Effect.gen(function* endByTime() {
    const sql = yield* SqlClient.SqlClient;
    yield* renew(token, 1);
    yield* waitFor(
      "the end of the lease",
      sql`SELECT 1 FROM pool_leases WHERE pool=${token.pool}
        AND expires_at <= clock_timestamp()`.pipe(
        Effect.map((rows) => rows.length === 1),
        Effect.orDie
      )
    );
  });

/** Until another session waits for this one, straight or behind others. */
const somebodyWaits = (what: string) =>
  SqlClient.SqlClient.use((sql) =>
    waitFor(
      what,
      sql`WITH RECURSIVE waiting(pid) AS (
          SELECT pg_backend_pid()
          UNION
          SELECT l.pid FROM pg_locks l JOIN waiting w
            ON w.pid = ANY(pg_blocking_pids(l.pid)) WHERE NOT l.granted
        ) SELECT pid FROM waiting WHERE pid <> pg_backend_pid()`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie
      ),
      { within: 5000 }
    )
  );

const renewalsPass = Effect.gen(function* renewUnderLoad() {
  const token = yield* acquire(randomUUID(), randomUUID(), ttl);
  const sql = yield* SqlClient.SqlClient;
  const over = yield* Deferred.make<undefined>();
  let work = 0;
  const book = Effect.gen(function* bookAgain() {
    while (!Deferred.isDoneUnsafe(over)) {
      yield* fenced(token, sql`SELECT pg_sleep(0.03)`);
      work += 1;
    }
  });
  const waits: number[] = [];
  const beat = Effect.gen(function* renewOften() {
    yield* waitFor("work on every connection", () => work > 100);
    for (let n = 0; n < 40; n += 1) {
      const from = performance.now();
      yield* renew(token, ttl);
      waits.push(performance.now() - from);
      yield* Effect.sleep(25);
    }
  }).pipe(Effect.ensuring(Deferred.succeed(over, undefined)));
  yield* Effect.all([beat, ...Array.from({ length: 50 }, () => book)], {
    concurrency: "unbounded",
    discard: true,
  });
  const longest = Math.max(...waits);
  assert.ok(longest < 1000, `a renewal waited ${longest} ms`);
  console.log(
    `PASS 40 renewals beside ${work} bookings, 50 at once, the slowest ${Math.round(longest)} ms`
  );
});

// A booking holds the row it found. Two renewals write new versions of it since,
// and the lock has to go along.
const endings = {
  acquire: (token: Generation) => acquire(token.pool, randomUUID(), ttl),
  capture: (token: Generation) =>
    SqlClient.SqlClient.use(
      (sql) =>
        sql`SELECT 1 FROM pool_leases WHERE pool=${token.pool} FOR UPDATE`
    ),
  release,
  takeOver: (token: Generation) => takeOver(token, randomUUID(), ttl),
};

const waitsForWork = (name: keyof typeof endings) =>
  Effect.gen(function* holdOn() {
    const sql = yield* SqlClient.SqlClient;
    const token = yield* acquire(randomUUID(), randomUUID(), ttl);
    const held = yield* Deferred.make<undefined>();
    const renewed = yield* Deferred.make<undefined>();
    const order: string[] = [];
    const booking = Effect.gen(function* bookSlowly() {
      yield* sql.withTransaction(
        Effect.gen(function* holdRow() {
          yield* check(token);
          yield* Deferred.succeed(held, undefined);
          yield* Deferred.await(renewed);
          yield* somebodyWaits(`${name} waits`);
          order.push("booking");
        })
      );
    });
    const ending = Effect.gen(function* endLease() {
      yield* Deferred.await(held);
      yield* renew(token, ttl);
      // Without the end of the lease neither of the two would touch it.
      yield* name === "acquire" || name === "takeOver"
        ? runOut(token)
        : renew(token, ttl);
      yield* Deferred.succeed(renewed, undefined);
      yield* endings[name](token);
      order.push(name);
    });
    yield* Effect.all([booking, ending], { concurrency: 2 });
    assert.deepEqual(order, ["booking", name]);
    console.log(`PASS ${name} waits for a booking, two renewals later`);
  });

/** Work whose view of the lease is older than what happens meanwhile. */
const oldView = (
  meanwhile: (
    token: Generation
  ) => Effect.Effect<unknown, unknown, SqlClient.SqlClient>
) =>
  Effect.gen(function* lookBack() {
    const sql = yield* SqlClient.SqlClient;
    const token = yield* acquire(randomUUID(), randomUUID(), ttl);
    const seen = yield* Deferred.make<undefined>();
    const done = yield* Deferred.make<undefined>();
    const work = yield* Effect.forkChild(
      Effect.result(
        sql.withTransaction(
          Effect.gen(function* checkLate() {
            yield* sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
            yield* sql`SELECT 1 FROM pool_leases`;
            yield* Deferred.succeed(seen, undefined);
            yield* Deferred.await(done);
            yield* check(token);
          })
        )
      )
    );
    yield* Deferred.await(seen);
    yield* meanwhile(token);
    yield* Deferred.succeed(done, undefined);
    return yield* Fiber.join(work);
  });

const oldViews = Effect.gen(function* proveOldViews() {
  // A sample of the quotas reads this way, and a renewal must not refuse it.
  const renewed = yield* oldView((token) => renew(token, ttl));
  assert.ok(Result.isSuccess(renewed));
  const replaced = {
    released: release,
    "released and acquired": (token: Generation) =>
      Effect.andThen(release(token), acquire(token.pool, randomUUID(), ttl)),
    "run out and taken over": (token: Generation) =>
      Effect.andThen(runOut(token), takeOver(token, randomUUID(), ttl)),
    "run out and acquired": (token: Generation) =>
      Effect.andThen(runOut(token), acquire(token.pool, randomUUID(), ttl)),
  };
  for (const [name, meanwhile] of Object.entries(replaced)) {
    const work = yield* oldView(meanwhile);
    assert.ok(Result.isFailure(work), `work passed on a lease ${name}`);
  }
  console.log("PASS no work passes its check on an old view of the lease");
});

// The usual isolation, with the check right behind the change of the owner.
const behindTheChange = Effect.gen(function* proveBehind() {
  const sql = yield* SqlClient.SqlClient;
  const token = yield* acquire(randomUUID(), randomUUID(), ttl);
  const changed = yield* Deferred.make<undefined>();
  const work = yield* Effect.forkChild(
    Deferred.await(changed).pipe(
      Effect.andThen(Effect.result(fenced(token, sql`SELECT 1`)))
    )
  );
  yield* sql.withTransaction(
    Effect.gen(function* changeOwner() {
      yield* release(token);
      yield* acquire(token.pool, randomUUID(), ttl);
      yield* Deferred.succeed(changed, undefined);
      yield* somebodyWaits("work behind the new owner");
    })
  );
  assert.ok(lostLease(yield* Fiber.join(work)));
  console.log("PASS work that waited for a new owner is refused");
});

// The lease ends while a booking is under way, and a successor already waits.
const noLateCommit = Effect.gen(function* proveLateCommit() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE bookings (generation bigint, at xid8 DEFAULT pg_current_xact_id())`;
  for (const successor of ["acquire", "takeOver"] as const) {
    const token = yield* acquire(randomUUID(), randomUUID(), ttl);
    const booked = yield* Deferred.make<undefined>();
    const next = yield* Effect.forkChild(
      Deferred.await(booked).pipe(
        Effect.andThen(runOut(token)),
        Effect.andThen(endings[successor](token))
      )
    );
    const late = yield* Effect.result(
      fenced(
        token,
        Effect.gen(function* bookLate() {
          yield* sql`INSERT INTO bookings(generation) VALUES (${token.generation})`;
          yield* Deferred.succeed(booked, undefined);
          yield* somebodyWaits("the successor waits");
        })
      )
    );
    assert.ok(lostLease(late));
    yield* Fiber.join(next);
    assert.deepEqual(yield* sql`SELECT 1 FROM bookings`, []);
  }
  console.log("PASS nothing is booked once a successor waits for the lease");
});

// Two start a new pool at once. The second one's statement began before the lease
// existed, so it holds no lock that waits for work, even if the lease is over by
// the time it gets on.
const firstLease = Effect.gen(function* proveFirst() {
  const sql = yield* SqlClient.SqlClient;
  const pool = randomUUID();
  const taken = yield* Deferred.make<undefined>();
  const second = yield* Effect.forkChild(
    Deferred.await(taken).pipe(
      Effect.andThen(Effect.result(acquire(pool, randomUUID(), ttl)))
    )
  );
  yield* sql.withTransaction(
    Effect.gen(function* takeFirst() {
      const token = yield* acquire(pool, randomUUID(), ttl);
      yield* Deferred.succeed(taken, undefined);
      yield* somebodyWaits("the second start");
      yield* runOut(token);
    })
  );
  assert.ok(lostLease(yield* Fiber.join(second)));
  const next = yield* acquire(pool, randomUUID(), ttl);
  assert.equal(next.generation, 2);
  console.log("PASS a start that never saw the lease does not replace it");
});

// What setup gives everybody but the writer: one column that never changes.
const restrictedRoles = Effect.gen(function* proveRoles() {
  const sql = yield* SqlClient.SqlClient;
  const token = yield* acquire(randomUUID(), randomUUID(), ttl);
  yield* sql`CREATE ROLE lease_reader`;
  yield* sql`CREATE ROLE lease_viewer`;
  yield* sql`ALTER TABLE pool_leases ADD COLUMN lock_only boolean GENERATED ALWAYS AS (false) STORED`;
  yield* sql`GRANT SELECT, UPDATE(lock_only) ON pool_leases TO lease_reader`;
  yield* sql`CREATE SCHEMA lease_viewer AUTHORIZATION lease_viewer`;
  yield* sql`CREATE VIEW lease_viewer.pool_leases AS
    SELECT pool, owner, generation, expires_at, lock_only FROM public.pool_leases`;
  yield* sql`GRANT SELECT, UPDATE(lock_only) ON lease_viewer.pool_leases TO lease_viewer`;
  for (const role of ["lease_reader", "lease_viewer"]) {
    const found = yield* sql.withTransaction(
      Effect.gen(function* readAs() {
        yield* sql`SET LOCAL ROLE ${sql(role)}`;
        yield* sql`SET LOCAL search_path TO "$user", public`;
        return yield* lookup(token.pool, token.owner);
      })
    );
    assert.equal(found.generation, token.generation);
    const refused = yield* Effect.result(
      sql.withTransaction(
        Effect.andThen(
          sql`SET LOCAL ROLE ${sql(role)}`,
          Effect.andThen(
            sql`SET LOCAL search_path TO "$user", public`,
            renew(token, ttl)
          )
        )
      )
    );
    assert.ok(Result.isFailure(refused));
  }
  yield* renew(token, ttl);
  console.log(
    "PASS roles that may only hold the lease can do that, and no more"
  );
});

export const proveLeaseLocks = async (connection: {
  readonly host: string;
  readonly password: Redacted.Redacted;
  readonly port: number;
  readonly username: string;
}) => {
  const database = `lease_locks_${randomUUID().replaceAll("-", "")}`;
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
      yield* renewalsPass;
      yield* waitsForWork("acquire");
      yield* waitsForWork("takeOver");
      yield* waitsForWork("release");
      yield* waitsForWork("capture");
      yield* oldViews;
      yield* behindTheChange;
      yield* noLateCommit;
      yield* firstLease;
      yield* restrictedRoles;
    }).pipe(
      Effect.provide(
        PgClient.layer({ ...connection, database, maxConnections: 55 })
      )
    )
  );
};
