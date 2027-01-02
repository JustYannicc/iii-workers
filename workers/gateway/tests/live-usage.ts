// Use only an empty disposable PostgreSQL database on a random loopback port.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  createLeaseTable,
  fenced,
  release,
} from "iii-effect-adapters/generation";
import { bucketTime, quarter } from "ledger/contracts";
import type { Seal, Turn } from "ledger/contracts";
import { day, record, retentionTime } from "ledger/ingest";

import { openOutbox } from "../src/team/outbox.ts";
import { proveBookingRestarts } from "./live-booking-restart.ts";
import { proveDatabaseRestarts } from "./live-database-restart.ts";
import { proveLeaseLocks } from "./live-lease-locks.ts";
import { proveLeaseLook } from "./live-lease-look.ts";
import { proveLedgerPause } from "./live-ledger-pause.ts";
import { proveLedgerRepairs } from "./live-ledger-stuck.ts";
import { provePackets } from "./live-packets.ts";
import { proveQuarterCloses } from "./live-quarter-close.ts";
import { proveTakeover } from "./live-takeover.ts";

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
const connection = {
  database: "postgres",
  host: "127.0.0.1",
  port,
  username: "postgres",
  password: Redacted.make(password),
};
const pg = PgClient.layer(connection);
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
  yield* release(replacement);
  yield* proveTakeover;
  yield* proveLeaseLook;
});
await Effect.runPromise(program.pipe(Effect.provide(pg)));
await proveLeaseLocks(connection);
await provePackets(connection);

// Give this one session a controllable database clock. The outbox, locks,
// commit callbacks, delivery and seal all run on PostgreSQL.
const certificates = Effect.gen(function* proveCertificates() {
  const sql = yield* SqlClient.SqlClient;
  const first = bucketTime(yield* retentionTime) + 2 * quarter;
  yield* sql`CREATE SCHEMA fixture`;
  yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
  yield* sql`INSERT INTO fixture.instant VALUES (${first - quarter})`;
  yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
  yield* sql`SET search_path TO public, fixture, pg_catalog`;
  const token = yield* acquire("example", randomUUID(), 6 * quarter);
  const writer = yield* openOutbox(token);
  const setTime = (millis: number) =>
    Effect.andThen(
      sql`UPDATE fixture.instant SET millis=${millis}`,
      TestClock.setTime(millis)
    );
  const evidence = { directoryRevision: 1, directoryHistory: "a".repeat(64) };
  const answer = {
    input: 1,
    output: 0,
    cacheRead: null,
    cacheWrite: null,
    firstTokenMs: null,
    generationMs: null,
    failed: false,
  };
  const people = [randomUUID(), randomUUID(), randomUUID()];
  for (const qualifies of [false, true]) {
    const bucket = qualifies ? first + quarter : first;
    yield* setTime(bucket + 1000);
    for (const [index, caller] of people.entries()) {
      const attempt = ticket();
      yield* fenced(token, writer.begin(attempt, "team", caller, 0, evidence));
      const finish = writer.finish(
        attempt.id,
        "ok",
        answer,
        "terminal",
        caller
      );
      if (!qualifies && index === 2) {
        assert.equal(
          yield* Effect.flip(
            fenced(token, Effect.andThen(finish, Effect.fail("rollback")))
          ),
          "rollback"
        );
        yield* fenced(
          token,
          writer.finish(attempt.id, "throttled", answer, "reselecting", caller)
        );
        yield* fenced(token, writer.finish(attempt.id, "denied"));
      } else {
        yield* fenced(token, finish);
      }
    }
    const pending = yield* sql`SELECT to_jsonb(o) FROM gateway_outbox o`;
    assert.equal(yield* writer.flush, 3);
    yield* setTime(bucket + quarter);
    assert.equal(yield* writer.certify, true);
    const [row] = yield* sql<{
      certificate: Seal;
    }>`SELECT certificate, cells FROM ledger_intervals WHERE bucket=${bucket}`;
    assert.equal(row?.certificate.witnessVersion, 1);
    assert.equal(row.certificate.poolSafe, qualifies);
    const attempts = yield* sql`SELECT to_jsonb(a) FROM ledger_attempts a`;
    for (const caller of people) {
      assert.ok(!JSON.stringify([pending, attempts, row]).includes(caller));
    }
  }

  // A replacement must skip its opening quarter, even with three completions.
  const partial = first + 2 * quarter;
  yield* setTime(partial + 1000);
  yield* release(token);
  const next = yield* acquire("example", randomUUID(), 2 * quarter);
  const replacement = yield* openOutbox(next);
  for (const caller of people) {
    const attempt = ticket();
    yield* fenced(
      next,
      replacement.begin(attempt, "team", caller, 0, evidence)
    );
    yield* fenced(
      next,
      replacement.finish(attempt.id, "ok", answer, "terminal", caller)
    );
  }
  assert.equal(yield* replacement.flush, 3);
  yield* setTime(partial + quarter);
  assert.equal(yield* replacement.certify, false);
  assert.deepEqual(
    yield* sql`SELECT 1 FROM ledger_intervals WHERE bucket=${partial}`,
    []
  );
});
await Effect.runPromise(
  certificates.pipe(
    Effect.provide(
      Layer.merge(
        TestClock.layer(),
        PgClient.layer({ ...connection, maxConnections: 1 })
      )
    )
  )
);
await Promise.all([
  proveDatabaseRestarts(),
  proveBookingRestarts(),
  proveQuarterCloses(),
  proveLedgerPause(),
  proveLedgerRepairs(),
]);
