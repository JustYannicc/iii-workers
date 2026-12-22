// watch::forecast on a real PostgreSQL, run by hand against an empty
// disposable instance: 36 days of synthetic minute readings for three
// providers, the function as the gateway calls it through a role holding only
// the six SELECT grants the planner needs, its answer against readProject's,
// the learning state, each grant shown to be needed, and how long one read
// holds the event loop. No engine, provider or network calls.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { Worker } from "node:worker_threads";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { call, serve, testLayer } from "iii-effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { initialize as ledger } from "ledger/ingest";

import { aliases } from "../src/aliases.ts";
import { forecastLive, published } from "../src/capacity-forecast.ts";
import {
  capture,
  initialize as initializeCollector,
} from "../src/collector.ts";
import { forecast, gauges } from "../src/contracts.ts";
import { readForecastLimit } from "../src/forecast-size.ts";
import { gaugeThread, planLimits, threadRead } from "../src/forecast-thread.ts";
import type { ForecastData } from "../src/forecast-thread.ts";
import { gaugesLive } from "../src/gauges.ts";
import { setup } from "../src/monitor.ts";
import { savePolicy } from "../src/policy.ts";
import { readProject } from "../src/queries.ts";

const port = Number(process.env.WATCH_TEST_PORT);
const password = process.env.WATCH_TEST_PASSWORD;
assert.ok(
  Number.isInteger(port) && port > 1024 && port <= 65_535 && port !== 5432
);
assert.ok(password !== undefined && password.length > 0);

const connect = (username: string, secret: string) =>
  PgClient.layer({
    database: "postgres",
    host: "127.0.0.1",
    username,
    port,
    password: Redacted.make(secret),
    startupParameters: { statement_timeout: "15000" },
  });
const owner = connect("postgres", password);
const readerSecret = randomBytes(24).toString("hex");
const reader = connect("forecast_reader", readerSecret);

const minute = 60_000;
const week = 604_800_000;
const now = Date.now();
// Even a run across UTC midnight stays well clear of the weekly reset.
const dayMs = 86_400_000;
const anchor = Math.floor(now / dayMs) * dayMs - 2 * dayMs;
const weekStartsOn = new Date(anchor).getUTCDay();
// Readings run up to the minute the seeding reaches, so the last is fresh.
const latest = () => Math.floor(Date.now() / minute) * minute;
const start = anchor - 5 * week;
const tables = [
  "watch_policy",
  "watch_alias_scope",
  "watch_readings",
  "access_enrollment",
  "access_enrollment_status",
  "ledger_intervals",
] as const;

// Three providers, three accounts each, drawing on weekdays from 08:00 to
// 18:00 UTC at a per-minute rate: about 60%, more than 100% and 30% of
// their weekly limits.
const providers = [
  { provider: "alpha", rate: 4 },
  { provider: "beta", rate: 7 },
  { provider: "gamma", rate: 2 },
] as const;
const accounts = ["one", "two", "three"] as const;
const limit = 20_000;
const active = (at: number) => {
  const day = new Date(at).getUTCDay();
  const hour = new Date(at).getUTCHours();
  return day >= 1 && day <= 5 && hour >= 8 && hour < 18;
};

const seedTables = Effect.gen(function* seedTables() {
  const sql = yield* SqlClient.SqlClient;
  yield* createLeaseTable;
  yield* ledger;
  yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, NULL::bigint AS cutoff`;
  yield* sql`CREATE TABLE access_enrollment(
    team TEXT NOT NULL, at_ms BIGINT NOT NULL, enrolled INTEGER NOT NULL)`;
  yield* sql`INSERT INTO access_enrollment VALUES ('alpha', 0, 5)`;
  const token = yield* acquire(randomUUID(), randomUUID(), 600_000);
  const policy = {
    annualLimit: null,
    otherMonthlyUsd: 0,
    prices: [],
    zone: "UTC",
    weekStartsOn,
  };
  yield* initializeCollector;
  yield* setup({ policy, token, delivery: null, healthFile: "unused" });
  yield* savePolicy({ ...policy, failureRate: 0.05, reserve: 0.2 });
});

const used = new Map<string, number>();
let nextReading = start;
let nextQuarter = start;
const appendHistory = Effect.gen(function* appendHistory() {
  const sql = yield* SqlClient.SqlClient;
  const names = yield* aliases;
  const samples: { at: number; payload: string; proof: string }[] = [];
  while (nextReading <= latest()) {
    const at = nextReading;
    const weekStart = Math.floor((at - anchor) / week) * week + anchor;
    const routes = providers.flatMap(({ provider, rate }) =>
      accounts.map((account) => {
        const key = `${provider}/${account}`;
        const drawn =
          at === weekStart ? 0 : (used.get(key) ?? 0) + (active(at) ? rate : 0);
        used.set(key, drawn);
        return {
          account: names.account(provider, account),
          model: "base",
          provider,
          connected: true,
          healthy: true,
          maxStreams: 3,
          streams: 0,
          billing: "quota",
          observedAt: at,
          windows: [
            {
              // A private balance has a bucket of its own.
              bucket: names.bucket(provider, `${account}-weekly`),
              cadence: "fixed",
              kind: "quota",
              limit,
              reserved: 0,
              shared: false,
              unit: "tokens",
              periodMs: week,
              observedAt: at,
              resetAt: weekStart + week,
              remaining: Math.max(0, limit - drawn),
            },
          ],
        };
      })
    );
    const payload = JSON.stringify({ at, routes, regular: true });
    samples.push({
      at,
      payload,
      proof: names.order.seal(
        at,
        payload,
        routes.map((_, rank) => rank)
      ),
    });
    nextReading += minute;
    if (samples.length === 1000 || nextReading > latest()) {
      yield* sql`INSERT INTO watch_readings(at_ms,payload,proof)
        SELECT (sample->>'at')::bigint,sample->>'payload',sample->>'proof'
        FROM jsonb_array_elements(${JSON.stringify(samples)}::jsonb) sample`;
      samples.length = 0;
    }
  }
  const quarter = Math.floor(Date.now() / 900_000) * 900_000;
  if (nextQuarter < quarter) {
    yield* sql`INSERT INTO ledger_intervals(bucket, certificate, cells)
      SELECT t, jsonb_build_object('bucket',t,'poolSafe',false,'teams','[]'::jsonb), '[]'::jsonb
      FROM generate_series(${nextQuarter}::bigint,${quarter - 900_000}::bigint,900000) t`;
    nextQuarter = quarter;
  }
});

const seedHistory = Effect.gen(function* seedHistory() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM watch_readings`;
  yield* appendHistory;
  yield* savePolicy({
    reserve: 0.2,
    failureRate: 0.05,
    annualLimit: null,
    otherMonthlyUsd: 0,
    weekStartsOn,
    zone: "UTC",
    prices: providers.map(({ provider }) => ({
      provider,
      equivalentAccount: "one",
      priceAsOf: latest(),
      monthlyUsdPerAccount: 25,
      fixedMonthlyUsd: 0,
    })),
  });
  return (nextReading - start) / minute;
});

const createReader = Effect.gen(function* createReader() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe(
    `CREATE ROLE forecast_reader LOGIN PASSWORD '${readerSecret}'`
  );
  yield* sql.unsafe(`GRANT SELECT ON ${tables.join(", ")} TO forecast_reader`);
});

// The function exactly as the gateway calls it, reading through `db`.
// The worker's own entry, started as a forecast thread, as Watch starts it.
const spawn = (data: ForecastData) =>
  new Worker(new URL("../src/index.ts", import.meta.url), {
    env: {
      POOL_NAME: process.env.POOL_NAME,
      POOL_WATCH_ALIAS_FILE: process.env.POOL_WATCH_ALIAS_FILE,
    },
    execArgv: [],
    resourceLimits: planLimits,
    workerData: data,
  });
const readerUrl = Redacted.make(
  `postgres://forecast_reader:${readerSecret}@127.0.0.1:${port}/postgres`
);

// The function exactly as the gateway calls it: by default through a
// thread on the reader's role, as Watch serves it; "loop" reads on this
// thread instead, for the comparison.
const asGateway = (
  teamSizes: readonly number[],
  via: "thread" | "loop" = "thread"
) =>
  call(forecast, { teamSizes }).pipe(
    Effect.provide(
      serve(
        forecastLive(
          via === "thread"
            ? threadRead(readerUrl, spawn)
            : (input) =>
                readProject(input).pipe(Effect.provide(Layer.orDie(reader))),
          undefined,
          undefined,
          readForecastLimit.pipe(Effect.provide(Layer.orDie(reader)))
        )
      ).pipe(
        Layer.provideMerge(
          testLayer({ name: "watch", caller: { worker: "gateway" } })
        )
      )
    )
  );

const expected = (teamSizes: readonly number[]) =>
  readProject({ teamSizes }).pipe(
    Effect.flatMap(published),
    Effect.map((value) => JSON.stringify({ maxAdded: 20, ...value })),
    Effect.provide(owner)
  );

// The planner reads the clock: an answer must equal the owner's read taken
// just before or just after it.
const sameAsPlanner = (teamSizes: readonly number[]) =>
  Effect.gen(function* compare() {
    const before = yield* expected(teamSizes);
    const value = yield* asGateway(teamSizes);
    const { maxAdded, ...projection } = value;
    const answer = JSON.stringify({ maxAdded, ...projection });
    const after = yield* expected(teamSizes);
    assert.ok(answer === before || answer === after);
    return value;
  });

await Effect.runPromise(seedTables.pipe(Effect.provide(owner)));
await Effect.runPromise(createReader.pipe(Effect.provide(owner)));

// One reading only: the planner is learning, and says so as itself.
await Effect.runPromise(
  capture(
    [
      {
        account: "one",
        model: "base",
        connected: true,
        healthy: true,
        provider: "alpha",
        observedAt: now,
        maxStreams: 3,
        restriction: null,
        billing: "quota",
        aliases: [],
        windows: [],
      },
    ],
    { streams: [], charges: [] },
    [{ account: "one", provider: "alpha", status: "connected" }]
  ).pipe(Effect.provide(owner))
);
const learning = await Effect.runPromise(sameAsPlanner([8]));
for (const stage of learning.stages) {
  for (const row of stage.providers) {
    assert.equal(row.quality, "learning");
  }
}

const seeded = performance.now();
const rows = await Effect.runPromise(seedHistory.pipe(Effect.provide(owner)));
const seedMs = performance.now() - seeded;

// Run first, while the last scheduled observation is still current.
const gaugeStart = performance.now();
const gaugeDelay = monitorEventLoopDelay({ resolution: 1 });
gaugeDelay.enable();
const overview = await Effect.runPromise(
  call(gauges, {}).pipe(
    Effect.provide(
      serve(gaugesLive(gaugeThread(readerUrl, spawn))).pipe(
        Layer.provideMerge(
          testLayer({ name: "watch", caller: { worker: "gateway" } })
        )
      )
    )
  )
);
gaugeDelay.disable();
const gaugeMs = Math.round(performance.now() - gaugeStart);
assert.equal(overview.providers.length, providers.length);
const alpha = overview.providers.find((row) => row.provider === "alpha");
assert.ok(alpha && "sparePercent" in alpha, JSON.stringify(overview));
assert.equal(alpha.state, "ready");
assert.equal(alpha.sparePercent, 40);
assert.equal(alpha.additional, 0);
assert.equal(alpha.reservePercent, 20);

// A later timing trial can time out under load. Keep the result of the
// independent gauge assertions visible even in that case.
process.stderr.write(`Gauge checks passed in ${gaugeMs} ms\n`);
const additions = [8];
const assertReady = (answer: typeof forecast.output.Type) => {
  assert.equal(answer.asOf, nextReading - minute);
  assert.equal(answer.stages.length, additions.length + 1);
  for (const stage of answer.stages) {
    assert.equal(stage.providers.length, providers.length);
    for (const row of stage.providers) {
      assert.equal(row.quality, "ready", row.reason ?? row.provider);
    }
  }
};
const refreshHistory = appendHistory.pipe(Effect.provide(owner));
await Effect.runPromise(refreshHistory);
const ready = await Effect.runPromise(sameAsPlanner(additions));
assertReady(ready);

// How long one read holds the loop, with the loop sampled every millisecond.
// How long reads hold this thread, sampled every millisecond: five through
// the forecast thread, as served, and five on this thread for comparison.
const ms = (nanos: number) => Math.round(nanos / 1e5) / 10;
const timed = (via: "thread" | "loop") =>
  Effect.gen(function* timeReads() {
    const delay = monitorEventLoopDelay({ resolution: 1 });
    const taken: number[] = [];
    for (let run = 0; run < 5; run += 1) {
      yield* refreshHistory;
      delay.enable();
      const begun = performance.now();
      const answer = yield* asGateway(additions, via);
      const elapsed = Math.round(performance.now() - begun);
      delay.disable();
      assertReady(answer);
      taken.push(elapsed);
      process.stderr.write(`Forecast via ${via} in ${elapsed} ms\n`);
    }
    return {
      readMs: taken,
      loopDelayMs: {
        max: ms(delay.max),
        p99: ms(delay.percentile(99)),
        p50: ms(delay.percentile(50)),
      },
    };
  });
const thread = await Effect.runPromise(timed("thread"));
const loop = await Effect.runPromise(timed("loop"));

const grant = (statement: string) =>
  Effect.gen(function* change() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe(statement);
  }).pipe(Effect.provide(owner));

// Every grant is needed: without any one, the forecast is unavailable.
await Effect.runPromise(
  Effect.gen(function* eachGrant() {
    for (const table of tables) {
      yield* grant(`REVOKE SELECT ON ${table} FROM forecast_reader`);
      const failure = yield* Effect.flip(asGateway([]));
      assert.equal(failure._tag, "ForecastUnavailable", table);
      assert.equal(failure.message, "Capacity forecast unavailable");
      yield* grant(`GRANT SELECT ON ${table} TO forecast_reader`);
    }
  })
);

process.stdout.write(
  `${JSON.stringify({
    readings: rows,
    teamSizes: additions,
    routesPerReading: providers.length * accounts.length,
    seedMs: Math.round(seedMs),
    gaugeMs,
    gaugeDelayMs: ms(gaugeDelay.max),
    gauges: overview.providers,
    thread,
    loop,
    qualities: ready.stages.map((stage) =>
      stage.providers.map((row) => row.quality)
    ),
  })}\n`
);
