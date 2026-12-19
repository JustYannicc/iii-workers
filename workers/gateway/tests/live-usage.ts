// Use only an empty disposable PostgreSQL database on a random loopback port.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  createLeaseTable,
  fenced,
  release,
} from "iii-effect-adapters/generation";
import type { Turn } from "ledger/contracts";
import { day, record, retentionTime } from "ledger/ingest";

import { openOutbox } from "../src/team/outbox.ts";

const port = Number(process.env.OUTBOX_TEST_PORT);
const password = process.env.OUTBOX_TEST_PASSWORD;
assert.ok(
  Number.isInteger(port) &&
    port > 1024 &&
    port !== 5432 &&
    port <= 65_535 &&
    password !== undefined &&
    password.length > 0
);
const pg = PgClient.layer({
  database: "postgres",
  host: "127.0.0.1",
  port,
  username: "postgres",
  password: Redacted.make(password),
});
const ticket = () => ({
  id: randomUUID(),
  provider: "lab",
  model: "tiny",
  peakStreams: 1,
});
const program = Effect.gen(function* proveUsage() {
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
    []
  );
  yield* createLeaseTable;
  const token = yield* acquire("example", randomUUID(), 60_000);
  assert.equal(
    (yield* Effect.flip(sql.withTransaction(openOutbox(token))))._tag,
    "InvalidAttempt"
  );
  const writer = yield* openOutbox(token);
  const first = ticket();
  const caller = randomUUID();
  const start = writer.begin(first, "team", caller, 37);
  assert.equal((yield* Effect.flip(start))._tag, "InvalidAttempt");
  assert.equal(
    (yield* Effect.flip(sql.withTransaction(writer.flush)))._tag,
    "InvalidAttempt"
  );
  assert.equal(
    (yield* Effect.flip(sql.withTransaction(writer.certify)))._tag,
    "InvalidAttempt"
  );
  assert.equal(
    yield* Effect.flip(
      fenced(token, Effect.andThen(start, Effect.fail("rollback")))
    ),
    "rollback"
  );
  assert.deepEqual(yield* sql`SELECT * FROM gateway_outbox`, []);
  yield* fenced(token, start);
  assert.equal(
    (yield* Effect.flip(writer.finish(first.id, "ok")))._tag,
    "InvalidAttempt"
  );
  assert.equal((yield* Effect.flip(openOutbox(token)))._tag, "InvalidAttempt");
  const other = yield* acquire("other", randomUUID(), 60_000);
  assert.equal((yield* Effect.flip(openOutbox(other)))._tag, "InvalidAttempt");
  assert.equal(yield* writer.flush, 0);
  assert.deepEqual(yield* sql`SELECT * FROM ledger_attempts`, []);

  yield* release(token);
  const replacement = yield* acquire(token.pool, randomUUID(), 60_000);
  const recovered = yield* openOutbox(replacement);
  assert.equal((yield* Effect.flip(writer.flush))._tag, "LeaseLost");
  assert.equal((yield* Effect.flip(writer.certify))._tag, "LeaseLost");
  assert.equal(
    (yield* Effect.flip(sql.withTransaction(start)))._tag,
    "LeaseLost"
  );
  assert.equal(
    (yield* Effect.flip(sql.withTransaction(writer.finish(first.id, "ok"))))
      ._tag,
    "LeaseLost"
  );
  assert.equal(yield* writer.expiredPending, undefined);
  assert.equal(yield* recovered.flush, 1);
  const [interrupted] = yield* sql<{
    turn: Turn;
  }>`SELECT turn FROM ledger_attempts WHERE delivery=${first.id}`;
  assert.equal(interrupted?.turn.status, "interrupted");
  assert.equal(interrupted.turn.input, null);
  assert.equal(interrupted.turn.waitMs, 50);

  const second = ticket();
  yield* fenced(replacement, recovered.begin(second, "team", caller, 1));
  yield* fenced(
    replacement,
    recovered.finish(second.id, "throttled", undefined, "reselecting")
  );
  assert.equal(yield* recovered.flush, 0);
  yield* fenced(
    replacement,
    recovered.finish(second.id, "throttled", undefined, "retried")
  );
  const [pending] = yield* sql<{
    turn: Turn;
  }>`SELECT turn FROM gateway_outbox WHERE delivery=${second.id}`;
  assert.equal(pending?.turn.final, false);
  assert.ok(!JSON.stringify(pending).includes(caller));
  yield* record({ deliveryId: second.id, turn: pending.turn });
  const delivered = yield* Effect.all([recovered.flush, recovered.flush], {
    concurrency: 2,
  });
  assert.deepEqual(
    delivered.toSorted((a, b) => a - b),
    [0, 1]
  );
  assert.equal((yield* sql`SELECT 1 FROM ledger_attempts`).length, 2);
  assert.deepEqual(yield* sql`SELECT * FROM gateway_outbox`, []);

  const pendingId = ticket();
  yield* fenced(replacement, recovered.begin(pendingId, "team", caller, 0));
  const now = yield* retentionTime;
  // Advance only the app clock. PostgreSQL controls expiry.
  const skew = (ms: number) =>
    Effect.andThen(TestClock.setTime(ms), recovered.flush).pipe(
      Effect.provide(TestClock.layer())
    );
  assert.equal(yield* skew(now + 31 * day), 0);
  assert.equal(yield* recovered.expiredPending, false);
  assert.equal((yield* sql`SELECT 1 FROM gateway_outbox`).length, 1);
  yield* sql`UPDATE gateway_outbox SET bucket=bucket-${31 * day},
    turn=jsonb_set(turn,'{bucket}',to_jsonb(bucket-${31 * day}))`;
  // Make delivery fail after expiry has run. The deletion must roll back
  // and the writer cannot yet claim a clean or a committed expiry.
  yield* sql`INSERT INTO gateway_outbox(delivery,bucket,turn,ready)
    SELECT delivery,bucket,jsonb_set(turn,'{input}','7'),true FROM ledger_attempts
    WHERE delivery=${first.id}`;
  assert.equal((yield* Effect.flip(recovered.flush))._tag, "LedgerError");
  assert.equal(yield* recovered.expiredPending, undefined);
  assert.equal((yield* sql`SELECT 1 FROM gateway_outbox`).length, 2);
  yield* sql`DELETE FROM gateway_outbox WHERE delivery=${first.id}`;
  assert.equal(yield* skew(now - 31 * day), 0);
  assert.equal(yield* recovered.expiredPending, true);
  assert.deepEqual(yield* sql`SELECT * FROM gateway_outbox`, []);
  assert.equal(yield* recovered.flush, 0);
  assert.equal(yield* recovered.expiredPending, true);
});
await Effect.runPromise(program.pipe(Effect.provide(pg)));
