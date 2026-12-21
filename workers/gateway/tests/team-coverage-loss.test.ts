import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import {
  Clock,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Logger,
  References,
} from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  createLeaseTable,
  fenced,
  release,
} from "iii-effect-adapters/generation";
import { quarter } from "ledger/contracts";
import { initialize } from "ledger/ingest";
import { test } from "vitest";

import { recover } from "../src/team/managed-recovery.ts";
import { runTeam, statusHolder } from "../src/team/runtime.ts";
import {
  initializeUsageStorage,
  UsageStorageMismatch,
} from "../src/team/usage-storage.ts";
import { WriterSignals } from "../src/team/writer-signals.ts";
import { postgres } from "./team-postgres.ts";
import { start } from "./team-usage-writer.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";
import { collectSignals } from "./writer-signals.ts";

const history = (active: boolean, tracking = false) =>
  Effect.gen(function* replaceWriter() {
    const config = { ...configFor(yield* directory), ttlMs: 10 * quarter };
    const { backend } = yield* vaultFixture;
    const sql = yield* SqlClient.SqlClient;
    const now = start + 1234;
    yield* sql`CREATE SCHEMA fixture`;
    yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
    yield* sql`INSERT INTO fixture.instant VALUES (${now})`;
    yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
    yield* sql`SET search_path TO public, fixture, pg_catalog`;
    yield* TestClock.setTime(now);
    yield* createLeaseTable;
    if (tracking) {
      yield* initialize;
      yield* initializeUsageStorage;
    }
    const token = yield* acquire(config.pool, randomUUID(), config.ttlMs);
    const { outbox: writer } = yield* recover(config, token).pipe(
      Effect.scoped,
      Effect.provide(backend)
    );
    const marker = randomUUID();
    if (active) {
      const attempt = {
        id: randomUUID(),
        model: "tiny",
        provider: "lab",
        peakStreams: 1,
      };
      yield* fenced(token, writer.begin(attempt, "blue", marker, 0));
    }
    yield* release(token);

    const logs: unknown[] = [];
    const opened = yield* Deferred.make<undefined>();
    const status = statusHolder();
    const { signals, events, generations } = collectSignals();
    const scheduler = yield* TestClock.make();
    const wall = yield* Clock.Clock;
    const service = yield* Effect.forkChild(
      runTeam(
        config,
        () =>
          Effect.succeed(
            Deferred.succeed(opened, undefined).pipe(
              Effect.andThen(Effect.never)
            )
          ),
        status,
        new Set([
          Logger.make(({ message, fiber }) => {
            logs.push([
              message,
              fiber.getRef(References.CurrentLogAnnotations),
              fiber.getRef(References.CurrentLogSpans),
            ]);
          }),
        ])
      ).pipe(
        Effect.scoped,
        Effect.provide(backend),
        Effect.provideService(WriterSignals, signals),
        Effect.provideService(Clock.Clock, {
          ...scheduler,
          currentTimeMillis: wall.currentTimeMillis,
          currentTimeMillisUnsafe: () => wall.currentTimeMillisUnsafe(),
        }),
        Effect.annotateLogs({ caller: marker }),
        Effect.withLogSpan(marker)
      )
    );
    yield* Effect.raceFirst(Deferred.await(opened), Fiber.join(service));
    assert.equal(status.restartTracking, tracking);
    assert.deepEqual(generations, [2]);
    assert.deepEqual(events, ["usage_coverage_gap"]);
    assert.deepEqual(logs, [
      [["usage_coverage_gap"], { generation: 2, quarter: start }, []],
      [[tracking ? "Restart tracking on" : "Restart tracking off"], {}, []],
    ]);
    assert.deepEqual(
      yield* sql`SELECT pool, generation::int, quarter::float8 FROM gateway_usage_takeovers`,
      [{ pool: config.pool, generation: 2, quarter: start }]
    );
    // Keep the maintenance scheduler frozen. Both clocks see five whole
    // quarters and one still open when the worker scope closes.
    const stop = start + 6 * quarter + 1000;
    yield* sql`UPDATE fixture.instant SET millis=${stop}`;
    yield* TestClock.setTime(stop);
    yield* Fiber.interrupt(service);
    assert.equal(status.draining, true);
    assert.deepEqual(
      yield* sql`SELECT bucket::float8 FROM ledger_intervals ORDER BY bucket`,
      Array.from({ length: 5 }, (_, i) => ({
        bucket: start + (i + 1) * quarter,
      }))
    );
    assert.deepEqual(
      yield* sql`SELECT count(*)::int AS n FROM ledger_attempts`,
      [{ n: Number(active) }]
    );
    return logs;
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(postgres, TestClock.layer()))
  );

test("a takeover logs the same gap with or without a caller and a drain seals only whole quarters", async () => {
  const idle = await Effect.runPromise(history(false));
  assert.deepEqual(await Effect.runPromise(history(true)), idle);
});

test("a provisioned writer reports tracking without changing the takeover warning", async () => {
  await Effect.runPromise(history(false, true));
});

test.each([
  ["gateway_usage_progress", "tracking_refused_progress"],
  ["gateway_usage_ranges", "tracking_refused_ranges"],
  ["gateway_usage_admissions", "tracking_refused_admissions"],
  ["ledger_usage_losses", "tracking_refused_losses"],
] as const)(
  "a partial tracking installation refuses recovery with %s",
  async (table, code) => {
    await Effect.runPromise(
      Effect.gen(function* incompleteSetup() {
        const config = { ...configFor(yield* directory), ttlMs: 10 * quarter };
        const { backend } = yield* vaultFixture;
        const sql = yield* SqlClient.SqlClient;
        yield* createLeaseTable;
        yield* initialize;
        yield* initializeUsageStorage;
        const { signals, events } = collectSignals();
        yield* table === "gateway_usage_admissions"
          ? sql`DROP TABLE gateway_usage_admissions`
          : sql`ALTER TABLE ${sql(table)} ADD COLUMN unexpected integer`;
        const token = yield* acquire(config.pool, randomUUID(), config.ttlMs);
        const logs: unknown[] = [];
        const marker = randomUUID();
        const loggers = new Set([
          Logger.make(({ message, fiber }) => {
            logs.push([
              message,
              fiber.getRef(References.CurrentLogAnnotations),
              fiber.getRef(References.CurrentLogSpans),
            ]);
          }),
        ]);
        const failure = yield* recover(config, token, loggers).pipe(
          Effect.provideService(WriterSignals, signals),
          Effect.scoped,
          Effect.provide(backend),
          Effect.annotateLogs({ caller: marker }),
          Effect.withLogSpan(marker),
          Effect.flip
        );
        assert.ok(failure instanceof UsageStorageMismatch);
        assert.equal(failure.table, table);
        assert.deepEqual(events, [code]);
        assert.deepEqual(logs, [
          [
            [
              `Restart tracking refused: check ${table}. Restore missing history before running node workers/pools/src/setup/database.ts init.`,
            ],
            {},
            [],
          ],
        ]);
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  }
);
