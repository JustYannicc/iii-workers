import assert from "node:assert/strict";

import { PgClient } from "@effect/sql-pg";
import { PGlite } from "@electric-sql/pglite";
import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import { acquire, check, lookup } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { start } from "./team-pause-fixture.ts";
import { postgres, postgresWire, postgresWithFaults } from "./team-postgres.ts";

test.for(["due", "queued"] as const)(
  "a renewal %s at release cannot fault the writer or restore the lease",
  async (timing, t) => {
    const db = await PGlite.create();
    t.onTestFinished(async () => {
      await db.close();
    });
    const committed = Deferred.makeUnsafe<undefined>();
    const answered = Deferred.makeUnsafe<undefined>();
    let connection: ReturnType<typeof postgresWire> | undefined;
    let releasing = false;
    let reply: (() => void) | undefined;
    const database = PgClient.layer({
      minConnections: 1,
      maxConnections: 2,
      ssl: false,
      stream: () => {
        const wire = postgresWire(db, {
          withhold: (response) => {
            if (response.includes("UPDATE 0\0")) {
              Deferred.doneUnsafe(answered, Effect.undefined);
            }
            // Wait for ReadyForQuery (idle), whether release uses an implicit
            // transaction or an explicit COMMIT. Only then use the second client.
            if (
              !releasing ||
              response.at(-1) !== 73 ||
              !(
                response.includes("UPDATE 1\0") || response.includes("COMMIT\0")
              )
            ) {
              return false;
            }
            releasing = false;
            reply = () => {
              wire.push(response);
            };
            Deferred.doneUnsafe(committed, Effect.undefined);
            return true;
          },
        });
        connection ??= wire;
        return wire;
      },
    });
    await Effect.runPromise(
      Effect.gen(function* overlap() {
        const { runtime, scheduler, faults, confirmations } = yield* start();
        const { pool } = runtime.token;
        assert.equal(yield* runtime.ready, true);
        assert.equal(
          yield* Effect.isFailure(acquire(pool, "competitor", 30_000)),
          true
        );
        yield* check(runtime.token);
        yield* scheduler.adjust(5000);
        yield* waitFor(
          "renewal before release",
          () => confirmations.length === 2
        );
        const heartbeat = connection;
        assert.ok(heartbeat);
        if (timing === "queued") {
          // Model a renewal waiting on the row lock. The single-session
          // fixture must only execute it once the release has committed.
          heartbeat.cork();
          yield* scheduler.adjust(5000);
          yield* waitFor(
            "renewal submitted",
            () => heartbeat.writableLength > 0
          );
        } else {
          yield* scheduler.adjust(4999);
        }
        releasing = true;
        const drain = yield* Effect.forkChild(runtime.drain);
        yield* Deferred.await(committed);
        try {
          assert.equal(yield* runtime.ready, false);
          if (timing === "queued") {
            heartbeat.uncork();
            yield* Deferred.await(answered);
          } else {
            yield* scheduler.adjust(1);
          }
          assert.equal(yield* Effect.isFailure(check(runtime.token)), true);
          assert.equal(runtime.fresh(), false);
          assert.equal(
            yield* Effect.isFailure(runtime.run(Effect.die("admitted"))),
            true
          );
        } finally {
          reply?.();
        }
        yield* Fiber.join(drain);
        assert.deepEqual(faults, []);
        assert.deepEqual(confirmations, [25_000, 25_000]);
        const next = yield* acquire(pool, "successor", 30_000);
        assert.equal(next.generation, runtime.token.generation + 1);
      }).pipe(Effect.scoped, Effect.provide(database))
    );
  }
);

test("a different generation at release still faults the draining writer", async () => {
  await Effect.runPromise(
    Effect.gen(function* takeover() {
      const sql = yield* SqlClient.SqlClient;
      const { runtime, faults, confirmations } = yield* start();
      yield* sql`UPDATE pool_leases SET expires_at = clock_timestamp()`;
      const next = yield* acquire(runtime.token.pool, "successor", 30_000);
      yield* runtime.drain;
      assert.deepEqual(faults, ["lease_lost"]);
      assert.deepEqual(confirmations, [25_000, -1]);
      yield* check(next);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test.each(["rollback", "lost reply"] as const)(
  "release COMMIT with %s leaves admission closed and reports an uncertain stop",
  async (failure) => {
    let armed = false;
    const database = postgresWithFaults({
      loseCommit: () => armed && failure === "lost reply",
    });
    await Effect.runPromise(
      Effect.gen(function* uncertain() {
        const sql = yield* SqlClient.SqlClient;
        const { runtime, faults, confirmations } = yield* start();
        if (failure === "rollback") {
          yield* sql`CREATE FUNCTION refuse_release() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'release refused'; END $$`;
          yield* sql`CREATE CONSTRAINT TRIGGER refuse_release AFTER UPDATE ON pool_leases
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refuse_release()`;
        }
        armed = true;
        yield* runtime.drain;
        armed = false;
        assert.equal(runtime.isStopped(), true);
        assert.equal(yield* runtime.ready, false);
        assert.equal(
          yield* Effect.isFailure(runtime.run(Effect.die("admitted"))),
          true
        );
        assert.deepEqual(faults, ["release_unconfirmed"]);
        assert.deepEqual(confirmations, [25_000, -1]);
        const { pool, owner } = runtime.token;
        assert.equal(
          yield* Effect.isSuccess(lookup(pool, owner)),
          failure === "rollback"
        );
      }).pipe(Effect.scoped, Effect.provide(database))
    );
  }
);
