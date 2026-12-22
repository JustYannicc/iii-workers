import assert from "node:assert/strict";
import { Console as NodeConsole } from "node:console";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { Writable } from "node:stream";

import { Console, Context, Effect, Fiber, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  adminAuditStatus,
  initializeAdminAudit,
  recordAdminAudit,
} from "events/admin";
import { search } from "events/contracts";
import { call, serve, waitFor } from "iii-effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { afterEach, test, vi } from "vitest";

import { readAdminKey, verified } from "../../events/src/admin-record.ts";
import { searchLive } from "../../events/src/handlers.ts";
import { Recorder, recorder } from "../../events/src/recorder.ts";
import { settings } from "../../events/src/settings.ts";
import { storeAt } from "../../events/src/store.ts";
import { deliverOne } from "../src/team/audit-delivery.ts";
import { auditReading, monitorAudit } from "../src/team/audit-health.ts";
import { engineLogs } from "./team-audit-logs.ts";
import { postgres } from "./team-postgres.ts";
import { directory } from "./team-vault-fixture.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const miss = Effect.gen(function* miss() {
  const dir = yield* directory;
  const file = `${dir}/admin-events.sqlite`;
  const key = `${dir}/key`;
  writeFileSync(key, randomBytes(32).toString("hex"), { mode: 0o600 });
  vi.stubEnv("EVENTS_ADMIN_KEY_FILE", key);
  vi.stubEnv("EVENTS_MODE", "admin-only");
  vi.stubEnv("EVENTS_DATA_DIR", dir);
  const log = yield* engineLogs;
  const defaults = Schema.decodeUnknownSync(settings.schema)({});
  const worker = yield* Layer.build(
    serve(searchLive).pipe(
      Layer.provide(settings.of(defaults)),
      Layer.provide(storeAt(file)),
      Layer.provideMerge(
        recorder({
          file,
          name: "events",
          own: "events",
          settings: () => defaults,
        })
      ),
      Layer.provideMerge(log.engine)
    )
  );
  const { counts, flush } = Context.get(worker, Recorder);
  yield* log.ready;
  yield* createLeaseTable;
  yield* initializeAdminAudit;
  const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
  const sql = yield* SqlClient.SqlClient;
  const change = { operation: "key.revoke", outcome: "applied" } as const;
  yield* sql.withTransaction(recordAdminAudit(change));
  const pending = sql<{ delivery: string; at: number }>`SELECT delivery::text,
    floor(extract(epoch FROM occurred_at)*1000)::float8 AS at FROM events_admin_outbox`;
  const [row] = yield* pending;
  assert.ok(row);
  const event = { action: "administration", ...change, ...row };
  const send = deliverOne({ token, fresh: () => true }).pipe(
    Effect.tap(() => log.dispatch),
    Effect.provide(worker)
  );
  const retry =
    sql`UPDATE events_admin_outbox SET retry_at=clock_timestamp()`.pipe(
      Effect.andThen(send)
    );
  const indexed = call(search, { limit: 2 }).pipe(
    Effect.map(({ events }) => events.map((hit) => hit.event)),
    Effect.provide(worker)
  );

  assert.equal(yield* send, 0);
  const [first] = log.logs;
  assert.ok(first);
  assert.deepEqual(
    verified(readAdminKey(key), first.body, first.attributes["admin.proof"]),
    event
  );
  assert.deepEqual(yield* pending, [row]);
  assert.equal((yield* counts).received, 0);
  assert.deepEqual(yield* indexed, []);

  const confirm = (expectedSends: number) =>
    Effect.gen(function* confirmReceipt() {
      assert.deepEqual(yield* indexed, [event]);
      assert.deepEqual(yield* pending, [row]);
      assert.equal(yield* retry, 1);
      assert.deepEqual(yield* pending, []);
      assert.equal(yield* send, 0);
      assert.equal(log.sends(), expectedSends);
      const final = yield* counts;
      assert.equal(final.stored, 1);
      assert.equal(final.dropped, 0);
      assert.equal(final.waiting, 0);
      assert.deepEqual(yield* indexed, [event]);
    });
  return {
    confirm,
    counts,
    dir,
    flush,
    indexed,
    log,
    pending,
    retry,
    row,
    token,
  };
});

const run = async <E, A>(
  work: Effect.Effect<A, E, Effect.Services<typeof miss>>
) =>
  await Effect.runPromise(work.pipe(Effect.scoped, Effect.provide(postgres)));

test("reconnect indexes the missed signed delivery before the sender retries", async () => {
  await run(
    Effect.gen(function* caughtUp() {
      const { confirm, counts, log } = yield* miss;
      yield* log.reconnect();
      yield* waitFor(
        "missed record stored",
        counts.pipe(Effect.map((c) => c.caughtUp === 1))
      );
      assert.deepEqual(log.scans, [0, 1]);
      assert.equal((yield* counts).received, 0);
      assert.equal(log.sends(), 1);
      yield* confirm(1);
    })
  );
});

test("after eviction the same delivery reaches Events by live resend", async () => {
  await run(
    Effect.gen(function* evicted() {
      const { confirm, counts, flush, indexed, log, retry } = yield* miss;
      log.logs.length = 0;
      yield* log.reconnect();
      assert.deepEqual(log.scans, [0, 0]);
      assert.deepEqual(yield* indexed, []);
      assert.equal(yield* retry, 0);
      yield* flush;
      const result = yield* counts;
      assert.equal(result.received, 1);
      assert.equal(result.caughtUp, 0);
      yield* confirm(2);
    })
  );
});

test("a live resend racing the reconnect scan stores one event and retires one row", async () => {
  await run(
    Effect.gen(function* race() {
      const { confirm, counts, flush, log, retry } = yield* miss;
      yield* log.reconnect(true);
      assert.deepEqual(log.scans, [0, 1]);
      assert.equal(yield* retry, 0);
      yield* flush;
      assert.equal((yield* counts).stored, 1);
      yield* log.resume;
      yield* waitFor(
        "original recognized as duplicate",
        counts.pipe(Effect.map((c) => c.duplicates === 1))
      );
      const result = yield* counts;
      assert.equal(result.received, 1);
      assert.equal(result.caughtUp, 0);
      yield* confirm(2);
    })
  );
});

test("a missing observer leaves delivery pending and visibly unhealthy past the retry cap", async () => {
  await run(
    Effect.gen(function* absent() {
      const { counts, dir, indexed, log, pending, retry, row, token } =
        yield* miss;
      const sql = yield* SqlClient.SqlClient;
      assert.equal(yield* auditReading(token), false);
      assert.equal(yield* retry, 0);
      assert.deepEqual(yield* adminAuditStatus, {
        pending: true,
        degraded: true,
      });
      // Advance only the due date. The attempt counter saturates at seven,
      // but further claims still emit the original projection.
      for (let attempt = 3; attempt <= 9; attempt += 1) {
        assert.equal(yield* retry, 0);
        assert.deepEqual(yield* pending, [row]);
      }
      assert.equal(log.sends(), 9);
      assert.equal(new Set(log.logs.map((record) => record.body)).size, 1);
      assert.deepEqual(
        yield* sql`SELECT attempts, retry_at > clock_timestamp() AS scheduled
      FROM events_admin_outbox`,
        [{ attempts: 7, scheduled: true }]
      );
      assert.equal((yield* counts).received, 0);
      assert.deepEqual(yield* indexed, []);
      assert.equal(yield* auditReading(token), true);

      const file = `${dir}/audit.json`;
      let warnings = "";
      const output = new NodeConsole(
        new Writable({
          write(chunk: Buffer, _encoding, done) {
            warnings += chunk.toString("utf-8");
            done();
          },
        })
      );
      const sample = (at: number) =>
        Effect.gen(function* checkReading() {
          yield* TestClock.setTime(at);
          yield* TestClock.testClockWith((clock) =>
            waitFor("next audit sample scheduled", () =>
              clock.stateUnsafe().sleeps.some(([time]) => time === at + 30_000)
            )
          );
          assert.equal(
            readFileSync(file, "utf-8"),
            JSON.stringify({ checkedAt: at, healthy: false })
          );
        });
      yield* Effect.gen(function* monitor() {
        yield* TestClock.setTime(100);
        const running = yield* Effect.forkChild(
          monitorAudit(token, file).pipe(
            Effect.provideService(Console.Console, output)
          )
        );
        yield* sample(100);
        yield* sample(30_100);
        yield* Fiber.interrupt(running);
      }).pipe(Effect.provide(TestClock.layer()));
      assert.equal(
        warnings.match(
          /Administrative event delivery is delayed or unavailable/gu
        )?.length,
        1
      );
      assert.deepEqual(yield* pending, [row]);
    })
  );
});
