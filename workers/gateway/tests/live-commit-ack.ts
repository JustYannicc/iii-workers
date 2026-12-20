// Run only on an empty disposable PostgreSQL database. See team/outbox.md.
// One local connection loss after COMMIT. The writer stays in this process.
// This does not test a process crash at commit, a network fault, provider billing or a cloud deployment.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import type { Socket } from "node:net";

import { PgClient } from "@effect/sql-pg";
import { Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";

import { recover, verifyTakeover } from "./live-routing-usage.ts";
import { connection, pool } from "./routing-usage-fixture.ts";

const options = { ...connection, maxConnections: 1 };
let current: Socket | undefined;
const writerClient = PgClient.layer({
  ...options,
  stream: () => {
    current = connect({ host: options.host, port: options.port });
    return current;
  },
});
const observer = PgClient.layer(options);

const test = Effect.gen(function* loseAcknowledgement() {
  const sql = yield* SqlClient.SqlClient;
  const recovery = yield* recover(randomUUID());
  const [source] = yield* sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`;
  const socket = current;
  assert.ok(source && socket);

  // A deferred trigger holds the flush inside COMMIT, after the last DELETE.
  yield* sql`CREATE FUNCTION pause_commit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock(872321, 4491); RETURN OLD; END $$`;
  yield* sql`CREATE CONSTRAINT TRIGGER wait_before_commit AFTER DELETE ON gateway_outbox
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pause_commit()`;

  const observe = Effect.gen(function* observeCommit() {
    const db = yield* SqlClient.SqlClient;
    yield* db`SELECT pg_advisory_lock(872321, 4491)`;
    const flush = yield* Effect.forkChild(
      Effect.flip(recovery.writer.flush).pipe(
        Effect.provideService(SqlClient.SqlClient, sql)
      )
    );
    const counts = db`SELECT (SELECT count(*)::int FROM gateway_outbox) AS pending,
      (SELECT count(*)::int FROM ledger_attempts) AS deliveries`;
    try {
      yield* waitFor(
        "observer blocking the writer in COMMIT",
        db`SELECT pid FROM pg_stat_activity WHERE pid=${source.pid}
          AND query='COMMIT' AND wait_event='advisory'
          AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`.pipe(
          Effect.orDie,
          Effect.map((rows) => rows.length === 1)
        )
      );
      assert.deepEqual(yield* counts, [{ pending: 3, deliveries: 0 }]);
      assert.equal(current, socket);
      assert.equal(socket.destroyed, false);
      socket.pause();
      let forwarded = 0;
      socket.on("data", (bytes: Buffer) => {
        forwarded += bytes.length;
      });
      yield* db`SELECT pg_advisory_unlock(872321, 4491)`;

      // Wait for both PostgreSQL and the local socket, in either order.
      yield* waitFor(
        "committed flush with unread reply",
        db`SELECT pid FROM pg_stat_activity WHERE pid=${source.pid} AND state='idle'`.pipe(
          Effect.orDie,
          Effect.map((rows) => rows.length === 1 && socket.readableLength > 0)
        )
      );
      assert.deepEqual(yield* counts, [{ pending: 0, deliveries: 3 }]);
      assert.deepEqual(
        yield* db`SELECT delivery,turn FROM ledger_attempts ORDER BY delivery`,
        recovery.expected
      );
      assert.deepEqual(
        yield* db`SELECT delivery,estimate FROM ledger_attempts WHERE estimate IS NOT NULL`,
        recovery.estimates
      );
      assert.equal(socket.isPaused(), true);
      assert.equal(forwarded, 0);
      assert.equal(flush.pollUnsafe(), undefined);
    } finally {
      socket.destroy(new Error("fixture disconnect after commit"));
    }
    const failure = yield* Fiber.join(flush);
    assert.equal(failure._tag, "PrivateSqlError");
    assert.equal(failure.reason, "unavailable");
    assert.equal(failure.outcome, "uncertain");
    yield* db`UPDATE pool_leases SET expires_at=clock_timestamp() WHERE pool=${pool}`;
  });
  yield* observe.pipe(Effect.provide(observer));
  yield* verifyTakeover(recovery, 0);
});

await Effect.runPromise(test.pipe(Effect.provide(writerClient)));
