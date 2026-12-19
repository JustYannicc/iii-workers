import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import { initialize } from "../src/incidents.ts";
import type { Delivery, DeliveryResult } from "../src/outbox.ts";
import {
  acknowledge,
  claim,
  enqueueDigest,
  inspectFailed,
} from "../src/outbox.ts";

const at = 1_797_000_000_000;
const run = async <E>(
  scenario: Effect.Effect<void, E, SqlClient.SqlClient>
) => {
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  await Effect.runPromise(scenario.pipe(Effect.provide(live)));
};

const queue = Effect.gen(function* ready() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(initialize);
  const take = (now: number) =>
    sql.withTransaction(claim({ owner: "same-owner", now, leaseMs: 30_000 }));
  const record = (item: Delivery, now: number, result: DeliveryResult) =>
    sql.withTransaction(acknowledge({ ...item, now, result }));
  const add = (key: string, time = at) =>
    sql.withTransaction(enqueueDigest({ at: time, key, text: "Synthetic" }));
  return { add, record, sql, take };
});
const limited = (retryAfterMs: number): DeliveryResult => ({
  kind: "failed",
  failure: "transient",
  retryAfterMs,
});

test("a lost reply leaves the same event to retry and stale attempts cannot settle it", async () => {
  await run(
    Effect.gen(function* reclaim() {
      const { add, record, take } = yield* queue;
      const first = yield* add("first");
      yield* add("next", at + 1);
      const lost = yield* take(at);
      assert.ok(lost);
      assert.equal(yield* take(at + 29_999), undefined);
      const next = yield* take(at + 30_000);
      assert.ok(next);
      assert.equal(next.eventId, first.eventId);
      assert.equal(next.owner, lost.owner);
      assert.equal(next.attempt, 2);
      assert.equal(yield* record(lost, at + 30_001, { kind: "sent" }), false);
      assert.equal(yield* record(lost, at + 30_001, limited(120_000)), false);
      assert.equal(yield* record(next, at + 30_002, { kind: "sent" }), true);
      assert.equal(yield* record(next, at + 30_003, limited(120_000)), false);
      assert.ok(yield* take(at + 30_004));
    })
  );
});

test("a final rate limit holds other events through replacement", async () => {
  await run(
    Effect.gen(function* throttle() {
      const { add, record, sql, take } = yield* queue;
      yield* add("first");
      yield* sql`UPDATE watch_outbox SET attempts = 11`;
      const second = yield* add("second", at + 1);
      const item = yield* take(at);
      assert.ok(item);
      assert.equal(item.attempt, 12);
      assert.equal(yield* take(at + 1), undefined);
      assert.equal(yield* record(item, at + 2, limited(120_000)), true);
      assert.equal((yield* inspectFailed())[0]?.eventId, item.eventId);
      yield* sql.withTransaction(initialize);
      yield* add("new", at + 3);
      assert.equal(yield* take(at + 120_001), undefined);
      assert.equal((yield* take(at + 120_002))?.eventId, second.eventId);
    })
  );
});

test("a shorter destination delay cannot shorten item backoff", async () => {
  await run(
    Effect.gen(function* waitForBoth() {
      const { add, record, take } = yield* queue;
      const first = yield* add("first");
      const item = yield* take(at);
      assert.ok(item);
      assert.equal(yield* record(item, at + 1, limited(10_000)), true);
      yield* add("next", at + 2);
      assert.equal(yield* take(at + 10_000), undefined);
      const other = yield* take(at + 10_001);
      assert.ok(other);
      assert.notEqual(other.eventId, first.eventId);
      assert.equal(yield* record(other, at + 10_002, { kind: "sent" }), true);
      assert.equal(yield* take(at + 30_000), undefined);
      assert.equal((yield* take(at + 30_001))?.eventId, first.eventId);
    })
  );
});

test("the final expired lease becomes inspectable without a thirteenth claim", async () => {
  await run(
    Effect.gen(function* loseAllReplies() {
      const { add, take } = yield* queue;
      const first = yield* add("first");
      for (let index = 0; index < 12; index += 1) {
        const item = yield* take(at + index * 30_000);
        assert.equal(item?.eventId, first.eventId);
        assert.equal(item?.attempt, index + 1);
      }
      assert.equal(yield* take(at + 360_000), undefined);
      assert.deepEqual(yield* inspectFailed(), [
        {
          attempts: 12,
          eventId: first.eventId,
          failedAt: at + 360_000,
          failure: "transient",
          kind: "digest",
        },
      ]);
    })
  );
});

test("claims and acknowledgments require a transaction, setup refuses a lost gate", async () => {
  await run(
    Effect.gen(function* loseDeadline() {
      const { add, sql, take } = yield* queue;
      yield* add("first");
      const unsafe = claim({ owner: "outside", now: at, leaseMs: 30_000 });
      assert.equal((yield* Effect.exit(unsafe))._tag, "Failure");
      const item = yield* take(at);
      assert.ok(item);
      const ack = acknowledge({
        ...item,
        now: at + 1,
        result: limited(120_000),
      });
      assert.equal((yield* Effect.exit(ack))._tag, "Failure");
      yield* sql`DELETE FROM watch_delivery_gate`;
      assert.equal(
        (yield* Effect.exit(sql.withTransaction(ack)))._tag,
        "Failure"
      );
      assert.equal((yield* Effect.exit(take(at + 30_000)))._tag, "Failure");
      assert.equal(
        (yield* Effect.exit(sql.withTransaction(initialize)))._tag,
        "Failure"
      );
      assert.deepEqual(yield* sql`SELECT * FROM watch_delivery_gate`, []);
      yield* sql`DROP TABLE watch_delivery_gate`;
      assert.equal(
        (yield* Effect.exit(sql.withTransaction(initialize)))._tag,
        "Failure"
      );
      assert.deepEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'watch_delivery_gate'`,
        []
      );
    })
  );
});

test("upgrading a populated outbox keeps leases, retries and terminal records", async () => {
  await run(
    Effect.gen(function* upgradeOutbox() {
      const sql = yield* SqlClient.SqlClient;
      // The schema before the delivery gate. No migration has run yet.
      yield* sql`CREATE TABLE IF NOT EXISTS watch_outbox (
        delivery_id TEXT PRIMARY KEY,
        dedupe_key TEXT NOT NULL UNIQUE,
        incident_id TEXT,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        available_at DOUBLE PRECISION NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        lease_owner TEXT,
        lease_until DOUBLE PRECISION,
        sent_at DOUBLE PRECISION,
        failed_at DOUBLE PRECISION,
        failure TEXT,
        thread_ts TEXT,
        created_at DOUBLE PRECISION NOT NULL
      )`;
      yield* sql`CREATE INDEX IF NOT EXISTS watch_outbox_due
        ON watch_outbox (status, available_at, lease_until)`;
      const payload = JSON.stringify({ at, kind: "digest", text: "Synthetic" });
      yield* sql`INSERT INTO watch_outbox
        (delivery_id, dedupe_key, kind, payload, status, available_at,
         attempts, lease_owner, lease_until, sent_at, failed_at, failure, created_at)
        VALUES
        ('active', 'digest:active', 'digest', ${payload}, 'claimed', ${at},
         2, 'previous', ${at + 30_000}, NULL, ${at - 30_000}, 'transient', ${at - 60_000}),
        ('waiting', 'digest:waiting', 'digest', ${payload}, 'pending', ${at + 60_000},
         2, NULL, NULL, NULL, ${at}, 'transient', ${at - 60_000}),
        ('done', 'digest:done', 'digest', ${payload}, 'sent', ${at},
         1, NULL, NULL, ${at}, NULL, NULL, ${at}),
        ('refused', 'digest:refused', 'digest', ${payload}, 'dead', ${at + 30_000},
         1, NULL, NULL, NULL, ${at}, 'permanent', ${at})`;
      const snapshot = sql`SELECT * FROM watch_outbox ORDER BY delivery_id`;
      const before = yield* snapshot;
      assert.equal(before.length, 4);
      const { add, record, take } = yield* queue;
      assert.deepEqual(yield* snapshot, before);
      assert.deepEqual(yield* sql`SELECT version FROM watch_migrations`, [
        { version: "delivery_gate" },
      ]);
      assert.deepEqual(
        yield* sql`SELECT singleton, blocked_until FROM watch_delivery_gate`,
        [{ singleton: 1, blocked_until: 0 }]
      );
      assert.deepEqual(yield* add("waiting"), {
        duplicate: true,
        eventId: "waiting",
      });
      assert.equal((yield* inspectFailed())[0]?.eventId, "refused");
      assert.equal(yield* take(at + 29_999), undefined);
      const retry = yield* take(at + 30_000);
      assert.ok(retry);
      assert.equal(retry.eventId, "active");
      assert.equal(retry.attempt, 3);
      assert.equal(yield* record(retry, at + 30_001, { kind: "sent" }), true);
      assert.equal(yield* take(at + 59_999), undefined);
      const waiting = yield* take(at + 60_000);
      assert.equal(waiting?.eventId, "waiting");
      assert.equal(waiting?.attempt, 3);
    })
  );
});

test("a surviving migration table without its marker cannot reset a lost deadline", async () => {
  await run(
    Effect.gen(function* partialRestore() {
      const { sql } = yield* queue;
      yield* sql`DELETE FROM watch_migrations`;
      yield* sql`DROP TABLE watch_delivery_gate`;
      assert.equal(
        (yield* Effect.exit(sql.withTransaction(initialize)))._tag,
        "Failure"
      );
      assert.deepEqual(yield* sql`SELECT version FROM watch_migrations`, []);
      assert.deepEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'watch_delivery_gate'`,
        []
      );
    })
  );
});
