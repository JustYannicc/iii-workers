// An empty disposable loopback database only. No engine, provider or Slack calls.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Layer, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { createLogger } from "evlog";
import { EvlogLogger, testLayer } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { initialize as ledger } from "ledger/ingest";

import { aliases } from "../src/aliases.ts";
import {
  capture,
  captureUnavailable,
  initialize as initializeCollector,
  readings,
} from "../src/collector.ts";
import { WatchUnavailable } from "../src/failure.ts";
import {
  evaluate,
  initialize as incidents,
  openIncidents,
} from "../src/incidents.ts";
import { checkMinute, setup } from "../src/monitor.ts";
import { claim, acknowledge } from "../src/outbox.ts";
import { savePolicy } from "../src/policy.ts";
import { readProject, readStatus } from "../src/queries.ts";
import { startupGeneration } from "../src/runtime.ts";
import { settings } from "../src/settings.ts";
import { verifyCutoff } from "./postgres-cutoff.ts";
import { verifyGrantRace, verifyRecovery } from "./postgres-grants.ts";
import { verifyInventoryHead } from "./postgres-inventory-head.ts";
import { verifyReadiness } from "./postgres-readiness.ts";

const port = Number(process.env.WATCH_TEST_PORT);
const password = process.env.WATCH_TEST_PASSWORD;
assert.ok(
  Number.isInteger(port) && port > 1024 && port <= 65_535 && port !== 5432
);
assert.ok(password !== undefined && password.length > 0);
const db = PgClient.layer({
  database: "postgres",
  host: "127.0.0.1",
  username: "postgres",
  port,
  password: Redacted.make(password),
});
const now = 1_797_000_000_000;
const observe = evaluate({
  at: now,
  observedProviders: ["alpha"],
  signals: [
    {
      provider: "alpha",
      kind: "capacity",
      severity: "critical",
      details: "All routes unavailable.",
    },
  ],
});

const first = Effect.gen(function* firstConnection() {
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
    []
  );
  const pool = randomUUID();
  const owner = randomUUID();
  const startup = startupGeneration(pool, owner);
  assert.equal((yield* Effect.flip(startup))._tag, "LeaseLost");
  yield* createLeaseTable;
  const token = yield* acquire(pool, owner, 30_000);
  assert.equal((yield* Effect.flip(startup))._tag, "LeaseLost");
  yield* initializeCollector;
  assert.equal(
    (yield* Effect.flip(startupGeneration(pool, randomUUID())))._tag,
    "LeaseLost"
  );
  assert.deepEqual(yield* startup, token);
  yield* release(token);
  assert.equal((yield* Effect.flip(startup))._tag, "LeaseLost");
  yield* incidents;
  yield* sql.withTransaction(capture([], { streams: [], charges: [] }, []));
  assert.equal((yield* readings(0, Number.MAX_SAFE_INTEGER)).length, 1);
  yield* Effect.result(
    sql.withTransaction(observe.pipe(Effect.andThen(Effect.fail("rollback"))))
  );
  assert.deepEqual(yield* openIncidents, []);
  yield* sql.withTransaction(observe);
  yield* sql.withTransaction(observe);
  const claims = yield* Effect.all(
    Array.from({ length: 6 }, () =>
      sql.withTransaction(claim({ owner: randomUUID(), now, leaseMs: 30_000 }))
    ),
    { concurrency: "unbounded" }
  );
  const winners = claims.filter((c) => c !== undefined);
  assert.equal(winners.length, 1);
  const [winner] = winners;
  assert.ok(winner);
  return winner;
});

const lost = await Effect.runPromise(first.pipe(Effect.provide(db)));
// A fresh client pool must recover the same delivery after lease expiry.
await Effect.runPromise(
  Effect.gen(function* recover() {
    const sql = yield* SqlClient.SqlClient;
    const owner = randomUUID();
    const at = now + 30_001;
    const retry = yield* sql.withTransaction(
      claim({ owner, now: at, leaseMs: 30_000 })
    );
    assert.ok(retry);
    assert.equal(retry.eventId, lost.eventId);
    assert.equal(retry?.attempt, 2);
    const success = { kind: "sent", threadTs: "1234567890.123456" } as const;
    const ack = (id: string) =>
      sql.withTransaction(
        acknowledge({
          attempt: retry.attempt,
          owner: id,
          now: at,
          eventId: lost.eventId,
          result: success,
        })
      );
    assert.equal(yield* ack(lost.owner), false);
    assert.equal(yield* ack(owner), true);
    assert.equal(
      yield* sql.withTransaction(claim({ owner, now: at, leaseMs: 30_000 })),
      undefined
    );
  }).pipe(Effect.provide(db))
);

await Effect.runPromise(
  Effect.gen(function* inspectPrivateReports() {
    const sql = yield* SqlClient.SqlClient;
    yield* ledger;
    yield* createLeaseTable;
    const token = yield* acquire(randomUUID(), randomUUID(), 30_000);
    const policy = {
      annualLimit: null,
      otherMonthlyUsd: 0,
      prices: [],
      zone: "UTC",
      weekStartsOn: 1,
    };
    const config = { policy, token, delivery: null, healthFile: "unused" };
    yield* setup(config);
    yield* savePolicy({ ...policy, failureRate: 0.05, reserve: 0.2 });
    yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, NULL::bigint AS cutoff`;
    yield* sql`CREATE TABLE access_enrollment(team TEXT, at_ms BIGINT, enrolled INTEGER)`;
    yield* sql`INSERT INTO access_enrollment VALUES ('alpha', 0, 4)`;
    const at = Date.now();
    yield* capture(
      [
        {
          account: "slot",
          model: "base",
          connected: false,
          healthy: false,
          provider: "alpha",
          observedAt: at,
          maxStreams: 3,
          restriction: null,
          billing: "quota",
          aliases: [],
          windows: [],
        },
      ],
      { streams: [], charges: [] },
      [{ account: "slot", provider: "alpha", status: "disconnected" }]
    );
    const status = yield* readStatus();
    assert.equal(status.providers[0]?.state, "disconnected");
    const projection = yield* readProject({ teamSizes: [2] });
    assert.equal(projection.enrolled, 4);
    assert.equal(projection.stages[1]?.headcount, 6);
    assert.equal(projection.stages[1]?.providers[0]?.quality, "learning");
    assert.equal(projection.stages[1]?.incrementalMonthlyUsd, null);
    yield* release(token);
    assert.equal((yield* Effect.result(setup(config)))._tag, "Failure");
  }).pipe(Effect.provide(db))
);

await Effect.runPromise(
  Effect.gen(function* verifyMinuteCheck() {
    const sql = yield* SqlClient.SqlClient;
    yield* createLeaseTable;
    yield* ledger;
    yield* sql`CREATE TABLE IF NOT EXISTS access_enrollment(
      team TEXT NOT NULL, at_ms BIGINT NOT NULL, enrolled INTEGER NOT NULL
    )`;
    const token = yield* acquire(randomUUID(), randomUUID(), 30_000);
    const directory = yield* Effect.tryPromise({
      try: async () => await mkdtemp(path.join(tmpdir(), "watch-minute-")),
      catch: () =>
        new WatchUnavailable({
          message: "Cannot create health test directory",
        }),
    });
    const healthFile = path.join(directory, "health.json");
    const config = {
      policy: {
        annualLimit: null,
        otherMonthlyUsd: 0,
        prices: [],
        zone: "UTC",
        weekStartsOn: 1,
      },
      token,
      delivery: null,
      healthFile,
    };
    let outboundCalls = 0;
    try {
      yield* setup(config);
      yield* initializeCollector;
      const at = Date.now();
      yield* capture(
        [
          {
            account: "disconnected-slot",
            aliases: [],
            billing: "quota",
            connected: false,
            healthy: false,
            maxStreams: 2,
            model: "synthetic-model",
            observedAt: at,
            provider: "synthetic-provider",
            restriction: null,
            windows: [],
          },
        ],
        { streams: [], charges: [] },
        [
          {
            account: "disconnected-slot",
            provider: "synthetic-provider",
            status: "disconnected",
          },
        ]
      );
      const service = Layer.mergeAll(
        settings.of({
          reserve: 0.2,
          failureRate: 0.05,
          retentionDays: 36,
        }),
        testLayer({
          intercept: (_call, proceed) => {
            outboundCalls += 1;
            return proceed;
          },
        })
      );
      const result = yield* Effect.result(
        checkMinute(config).pipe(
          Effect.provideService(EvlogLogger, createLogger()),
          Effect.provide(service)
        )
      );
      assert.equal(result._tag, "Success");
      const contents = yield* Effect.tryPromise({
        try: async () => await readFile(healthFile, "utf-8"),
        catch: () =>
          new WatchUnavailable({ message: "Cannot read health test file" }),
      });
      const flags = Schema.decodeUnknownSync(
        Schema.Struct({
          checkedAt: Schema.Finite,
          healthy: Schema.Boolean,
          deliveryFailed: Schema.Boolean,
        })
      )(JSON.parse(contents));
      assert.ok(Number.isFinite(flags.checkedAt));
      assert.equal(flags.healthy, false);
      assert.equal(flags.deliveryFailed, false);
      const openIncidentRows = yield* openIncidents;
      assert.ok(
        openIncidentRows.some(
          (incident) =>
            incident.provider === "synthetic-provider" &&
            incident.kind === "disconnected"
        )
      );
      const names = yield* aliases;
      const alias = names.account("synthetic-provider", "disconnected-slot");
      const key = names.incident("synthetic-provider", alias);
      const [incident] = yield* sql<{
        signal_key: string;
        details: string;
      }>`SELECT signal_key, details FROM watch_incidents WHERE provider='synthetic-provider' AND kind='disconnected'`;
      assert.equal(incident?.signal_key, key);
      const events = yield* sql`SELECT payload FROM watch_outbox`;
      assert.ok(events.length > 0);
      for (const value of ["disconnected-slot", alias, key]) {
        assert.ok(!JSON.stringify([events, incident?.details]).includes(value));
      }
      assert.equal(outboundCalls, 0);

      // An empty capture cannot clear the alarm for a missing inventory.
      yield* Effect.scoped(
        Effect.gen(function* verifyMissing() {
          const clock = yield* TestClock.make();
          const tick = checkMinute(config).pipe(
            Effect.provideService(EvlogLogger, createLogger()),
            Effect.provide(service),
            Effect.provideService(Clock.Clock, clock)
          );
          const start = Date.now() + 180_000;
          yield* clock.setTime(start);
          yield* tick;
          for (let i = 1; i <= 3; i += 1) {
            yield* clock.setTime(start + i * 60_000);
            yield* capture([], { charges: [], streams: [] }, []).pipe(
              Effect.provideService(Clock.Clock, clock)
            );
            yield* tick;
          }
          const [alarm] = yield* sql<{
            state: string;
            healthy_samples: number;
          }>`SELECT state, healthy_samples FROM watch_incidents WHERE provider='pool' AND kind='heartbeat'`;
          assert.equal(alarm?.state, "open");
          assert.equal(alarm?.healthy_samples, 0);

          // One reading is already a minute old when the inventory arrives.
          // It becomes stale one tick before the capture itself expires.
          const providers = ["delayed", "other"];
          const capturePair = (capturedAt: number, delay: number) =>
            capture(
              providers.map((provider, index) => ({
                provider,
                account: "disconnected-slot",
                aliases: [],
                billing: "quota",
                connected: true,
                healthy: true,
                maxStreams: 2,
                model: "synthetic-model",
                observedAt: index === 0 ? capturedAt - delay : capturedAt,
                restriction: null,
                windows: [],
              })),
              { charges: [], streams: [] },
              providers.map((provider) => ({
                account: "disconnected-slot",
                provider,
                status: "connected",
              }))
            ).pipe(Effect.provideService(Clock.Clock, clock));
          const staleProviders = sql<{
            provider: string;
          }>`SELECT provider FROM watch_incidents
            WHERE kind='readings' AND state='open' ORDER BY provider`.pipe(
            Effect.map((rows) => rows.map((row) => row.provider))
          );
          const fresh = start + 4 * 60_000;
          yield* clock.setTime(fresh);
          yield* capturePair(fresh, 60_000);
          yield* tick;
          assert.deepEqual(yield* staleProviders, ["synthetic-provider"]);
          yield* clock.setTime(fresh + 60_000);
          yield* tick;
          assert.deepEqual(yield* staleProviders, [
            "delayed",
            "synthetic-provider",
          ]);
          yield* clock.setTime(fresh + 120_000);
          yield* tick;
          assert.deepEqual(yield* staleProviders, [
            "delayed",
            "other",
            "synthetic-provider",
          ]);
          // Three fresh captures across four ticks. The repeated tick must
          // advance neither the provider nor the pool recovery counter.
          for (const [offset, count] of [
            [3, 1],
            [4, 1],
            [5, 2],
            [6, 3],
          ] as const) {
            const time = fresh + offset * 60_000;
            yield* clock.setTime(time);
            if (offset !== 4) {
              yield* capturePair(time, 0);
            }
            yield* tick;
            const candidates = yield* sql<{
              healthy_samples: number;
            }>`SELECT healthy_samples
              FROM watch_incidents WHERE state='open' AND (kind='heartbeat' OR (kind='readings' AND provider IN ('delayed','other')))`;
            assert.deepEqual(
              candidates.map((row) => row.healthy_samples),
              count === 3 ? [] : [count, count, count]
            );
          }
          assert.deepEqual(yield* staleProviders, ["synthetic-provider"]);
          const queued = yield* sql<{
            payload: string;
            attempts: number;
            status: string;
          }>`SELECT o.payload, o.attempts, o.status
            FROM watch_outbox o JOIN watch_incidents i USING (incident_id) WHERE i.kind='readings'`;
          assert.equal(queued.length, 5);
          for (const event of queued) {
            assert.equal(event.attempts, 0);
            assert.equal(event.status, "pending");
            assert.ok(!event.payload.includes("disconnected-slot"));
          }
        })
      );
      yield* release(token);
      const stale = yield* Effect.result(
        checkMinute(config).pipe(
          Effect.provideService(EvlogLogger, createLogger()),
          Effect.provide(service)
        )
      );
      assert.equal(stale._tag, "Failure");
      assert.equal(outboundCalls, 0);
    } finally {
      yield* Effect.tryPromise({
        try: async () => {
          await rm(directory, { recursive: true, force: true });
        },
        catch: () =>
          new WatchUnavailable({
            message: "Cannot remove health test directory",
          }),
      });
    }
  }).pipe(Effect.provide(db))
);

await Effect.runPromise(verifyRecovery.pipe(Effect.provide(db)));

await Effect.runPromise(verifyGrantRace(db).pipe(Effect.provide(db)));

// Seed two completed calendar weeks in the same layout as the minute collector.
// Sealed idle ledger quarters distinguish absent telemetry from zero blocked work.
await Effect.runPromise(
  Effect.gen(function* verifyCohortReplay() {
    const sql = yield* SqlClient.SqlClient;
    const current = Date.now();
    const week = 604_800_000;
    const minute = 60_000;
    const monday = 4 * 86_400_000;
    const end = Math.floor((current - monday) / week) * week + monday;
    const start = end - 2 * week;
    yield* sql`DELETE FROM watch_readings`;
    yield* sql`INSERT INTO ledger_intervals(bucket, certificate, cells)
      SELECT t, jsonb_build_object('bucket',t,'poolSafe',false,'teams','[]'::jsonb), '[]'::jsonb
      FROM generate_series(${start}::bigint,${end - 900_000}::bigint,900000) t`;
    const template = {
      account: "slot",
      model: "base",
      provider: "alpha",
      connected: true,
      healthy: true,
      maxStreams: 3,
      streams: 0,
      billing: "quota",
    };
    const window = {
      bucket: "weekly",
      cadence: "fixed",
      kind: "quota",
      limit: 20_000,
      reserved: 0,
      shared: false,
      unit: "tokens",
      periodMs: week,
    };
    const names = yield* aliases;
    const account = names.account(template.provider, template.account);
    const bucket = names.bucket(template.provider, window.bucket);
    const samples = [];
    for (
      let at = start;
      at <= current;
      at = at === end ? current : at + minute
    ) {
      const elapsed = (at - start) % week;
      const payload = JSON.stringify({
        at,
        routes: [
          {
            ...template,
            account,
            observedAt: at,
            windows: [
              {
                ...window,
                bucket,
                observedAt: at,
                resetAt: at - elapsed + week,
                remaining: 20_000 - Math.floor(elapsed / minute),
              },
            ],
          },
        ],
      });
      samples.push({ at, payload, proof: names.order.seal(at, payload, [0]) });
      if (samples.length === 1000 || at === current) {
        yield* sql`INSERT INTO watch_readings(at_ms,payload,proof)
          SELECT (sample->>'at')::bigint,sample->>'payload',sample->>'proof'
          FROM jsonb_array_elements(${JSON.stringify(samples)}::jsonb) sample`;
        samples.length = 0;
      }
      if (at === current) {
        break;
      }
    }
    yield* savePolicy({
      reserve: 0.2,
      failureRate: 0.05,
      annualLimit: null,
      otherMonthlyUsd: 0,
      weekStartsOn: 1,
      zone: "UTC",
      prices: [
        {
          provider: "alpha",
          equivalentAccount: "slot",
          priceAsOf: current,
          monthlyUsdPerAccount: 25,
          fixedMonthlyUsd: 0,
        },
      ],
    });
    const result = yield* readProject({ teamSizes: [4] });
    assert.deepEqual(
      result.stages.map((stage) => stage.providers[0]?.quality),
      ["ready", "ready"]
    );
    assert.deepEqual(
      result.stages.map((stage) => stage.providers[0]?.required),
      [1, 2]
    );
    assert.deepEqual(
      result.stages.map((stage) => stage.monthEndUsd),
      [25, 50]
    );

    // A failed read between two complete minutes must not look like an
    // idle interval. Nor can it replace an already committed sample.
    yield* Effect.scoped(
      Effect.gen(function* verifyUnavailable() {
        const token = yield* acquire(randomUUID(), randomUUID(), 30_000);
        const clock = yield* TestClock.make();
        const timed = Effect.provideService(Clock.Clock, clock);
        const failure = captureUnavailable(token, "regular").pipe(timed);
        yield* clock.setTime(start);
        yield* Effect.flip(failure);
        assert.equal((yield* readings(start, start))[0]?.routes.length, 1);
        const gap = start + minute / 2;
        yield* clock.setTime(gap);
        yield* failure;
        yield* failure;
        assert.deepEqual(yield* readings(gap, gap), [
          { at: gap, regular: true, unavailable: true, routes: [] },
        ]);
        const plan = yield* readProject({ teamSizes: [4] });
        for (const stage of plan.stages) {
          assert.equal(stage.providers[0]?.quality, "learning");
          assert.equal(stage.providers[0]?.demand, null);
          assert.equal(stage.providers[0]?.peakGap, null);
          assert.equal(stage.providers[0]?.required, null);
          assert.equal(stage.monthEndUsd, null);
        }
        const failedAt = current + minute;
        yield* clock.setTime(failedAt);
        yield* failure;
        const status = yield* readStatus().pipe(timed);
        assert.equal(status.asOf, failedAt);
        assert.deepEqual(status.providers, []);
        assert.ok(!Object.hasOwn(status, "readiness"));
        yield* clock.setTime(failedAt + 1000);
        yield* capture([], { streams: [], charges: [] }, [], "extra").pipe(
          timed
        );
        assert.deepEqual(yield* readStatus().pipe(timed), status);
        yield* Effect.flip(failure);
        yield* clock.setTime(failedAt + 2000);
        yield* capture([], { streams: [], charges: [] }, []).pipe(timed);
        assert.deepEqual(yield* readStatus().pipe(timed), status);
        yield* release(token);
        yield* clock.setTime(failedAt + minute);
        yield* Effect.flip(failure);
        assert.equal(
          (yield* readings(failedAt + minute, failedAt + minute)).length,
          0
        );
      })
    );
  }).pipe(Effect.provide(db))
);

await Effect.runPromise(verifyReadiness.pipe(Effect.provide(db)));

await Effect.runPromise(verifyCutoff.pipe(Effect.provide(db)));

await Effect.runPromise(
  verifyInventoryHead(db).pipe(
    Effect.provideService(EvlogLogger, createLogger()),
    Effect.provide(db)
  )
);
