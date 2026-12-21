// Use only an empty disposable PostgreSQL database on a random loopback port.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import type { Route } from "pool-routing";
import { initialize, readings } from "watch/collector";

import type { Capability } from "../src/proxy/client.ts";
import { makeRouter } from "../src/routing/router.ts";
import { sampleQuota } from "../src/team/quota-sampling.ts";
import type { ExpectedQuotaSlot } from "../src/team/quota-sampling.ts";
import { proveOverlap } from "./postgres-quota-overlap.ts";

const port = Number(process.env.SAMPLING_TEST_PORT);
const password = process.env.SAMPLING_TEST_PASSWORD;
assert.ok(
  Number.isInteger(port) &&
    port > 1024 &&
    port !== 5432 &&
    port <= 65_535 &&
    password !== undefined &&
    password.length > 0
);
const folder = await mkdtemp(path.join(tmpdir(), "sampling-"));
const aliasFile = path.join(folder, "alias");
await writeFile(aliasFile, randomBytes(32), { mode: 0o600 });
process.env.POOL_NAME = "example";
process.env.POOL_WATCH_ALIAS_FILE = aliasFile;

const pg = PgClient.layer({
  database: "postgres",
  host: "127.0.0.1",
  port,
  username: "postgres",
  password: Redacted.make(password),
});
const start = 1_800_000_000_000;
const route = (at: number): Route => ({
  provider: "lab",
  account: "one",
  model: "v1",
  aliases: [],
  billing: "quota",
  restriction: null,
  observedAt: at,
  connected: true,
  healthy: true,
  maxStreams: 4,
  windows: [
    {
      bucket: "minute",
      kind: "quota",
      unit: "requests",
      limit: 100,
      remaining: 80,
      observedAt: at,
      resetAt: at + 3_600_000,
      periodMs: 3_600_000,
      shared: false,
    },
  ],
});
const down = (at: number): Route => ({
  ...route(at),
  connected: false,
  healthy: false,
  windows: [],
});
const connected: Capability = {
  provider: "lab",
  account: "one",
  method: "loopback",
  status: "connected",
};
const disconnected: Capability = { ...connected, status: "disconnected" };
const expected: ExpectedQuotaSlot[] = [
  {
    provider: "lab",
    account: "one",
    method: "loopback",
    models: [
      { model: "v1", billing: "quota", eligible: true, buckets: ["minute"] },
    ],
  },
];

type Minute = Effect.Success<ReturnType<typeof readings>>[number];
const unavailable = (minute: Minute | undefined, at: number) => {
  assert.deepEqual(minute, {
    at,
    regular: true,
    unavailable: true,
    routes: [],
  });
};

const program = Effect.gen(function* proveSampling() {
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
    []
  );
  yield* createLeaseTable;
  const token = yield* acquire("example", randomUUID(), 600_000);
  yield* initialize;
  const clock = yield* TestClock.make();
  const options = {
    pool: token.pool,
    generation: token.generation,
    check: check(token),
    inventory: Effect.succeed([route(start)]),
    inactiveAccounts: [],
    maxQueue: 5,
    maxWaitMs: 1000,
    pinMs: 1000,
    maxAgeMs: 60_000,
    key: Redacted.make(randomUUID()),
  };
  const router = makeRouter(options);
  yield* router.initialize;
  yield* sql`CREATE SEQUENCE sampling_attempts`;
  yield* sql`CREATE FUNCTION sampling_count() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN PERFORM nextval('sampling_attempts'); RETURN NEW; END $$`;
  yield* sql`CREATE TRIGGER sampling_count BEFORE INSERT ON watch_readings
    FOR EACH ROW EXECUTE FUNCTION sampling_count()`;
  const attempts = sql<{ n: number }>`SELECT CASE WHEN is_called
    THEN last_value::int ELSE 0 END AS n FROM sampling_attempts`.pipe(
    Effect.map(([row]) => row?.n ?? 0)
  );

  // The inventory and capability reads take `reading` ms each and the write
  // transaction then waits `waiting` ms before Watch stamps the minute.
  // Counting snapshots shows each case reached capture, not a failed read.
  let snapshots = 0;
  const observe = (
    at: number,
    rows: readonly Capability[],
    routes: readonly Route[],
    reading: number,
    waiting: number,
    validAt?: (stored: number) => boolean
  ) =>
    Effect.gen(function* observeOnce() {
      yield* clock.setTime(at);
      const before = yield* attempts;
      const reached = snapshots;
      const plain: Parameters<typeof sampleQuota>[1] = {
        expected: Effect.succeed(expected),
        inventory: Effect.as(clock.adjust(reading), routes),
        capabilities: Effect.as(clock.adjust(reading), rows),
        router: {
          ...router,
          verifyInventory: (input) =>
            Effect.andThen(
              clock.adjust(waiting),
              router.verifyInventory(input)
            ),
          snapshot: Effect.tap(router.snapshot, () =>
            Effect.sync(() => {
              snapshots += 1;
            })
          ),
        },
      };
      const source = validAt ? { ...plain, validAt } : plain;
      yield* sampleQuota(token, source, "regular").pipe(
        Effect.provideService(Clock.Clock, clock)
      );
      const stored = at + 2 * reading + waiting;
      assert.equal((yield* attempts) - before, 1);
      assert.equal(snapshots - reached, 1);
      const [minute, ...rest] = yield* readings(at, stored);
      assert.equal(rest.length, 0);
      assert.equal(minute?.at, stored);
      return minute;
    });
  let at = start;
  const advance = () => {
    at += 1_000_000;
    return at;
  };
  const fresh = yield* observe(advance(), [connected], [route(at)], 0, 0);
  assert.equal(fresh?.routes[0]?.connected, true);

  // A disconnect is dated when the read began, not when the write landed.
  let t = advance();
  const late = yield* observe(t, [disconnected], [down(t)], 5000, 30_000);
  assert.equal(late?.routes[0]?.connected, false);
  assert.equal(late?.routes[0]?.observedAt, t);

  // Two minutes from the start of the read is Watch's gap: no longer current.
  t = advance();
  unavailable(
    yield* observe(t, [disconnected], [down(t)], 0, 120_000),
    t + 120_000
  );
  t = advance();
  const edge = yield* observe(t, [disconnected], [down(t)], 1, 119_997);
  assert.equal(edge?.routes[0]?.observedAt, t);
  t = advance();
  unavailable(
    yield* observe(t, [connected], [route(t)], 10_000, 110_000),
    t + 130_000
  );

  // The caller's own check still applies to fresh evidence.
  t = advance();
  unavailable(yield* observe(t, [connected], [route(t)], 0, 0, () => false), t);
  t = advance();
  unavailable(
    yield* observe(t, [connected], [route(t)], 0, 130_000, () => true),
    t + 130_000
  );
  // Even a malformed expectation that throws during validation is a read
  // failure. Record one gap, without attempting the successful insert.
  const gap: ExpectedQuotaSlot[] = [];
  gap.length = 1;
  const sparse = advance();
  yield* clock.setTime(sparse);
  const before = yield* attempts;
  yield* sampleQuota(
    token,
    {
      expected: Effect.succeed(gap),
      inventory: Effect.succeed([route(sparse)]),
      capabilities: Effect.succeed([connected]),
      router,
    },
    "regular"
  ).pipe(Effect.provideService(Clock.Clock, clock));
  unavailable((yield* readings(sparse, sparse))[0], sparse);
  assert.equal((yield* attempts) - before, 1);
  const stored = yield* sql`SELECT payload, proof FROM watch_readings`;
  assert.doesNotMatch(JSON.stringify(stored), /"one"|minute/u);
  yield* proveOverlap(token, options);
  // A rejected insert must not be retried as a gap. The sequence above
  // keeps its increment even though PostgreSQL rolls the statement back.
  yield* sql`CREATE FUNCTION fail_write() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'rejected'; END $$`;
  yield* sql`CREATE TRIGGER write_failure AFTER INSERT ON watch_readings
    FOR EACH ROW EXECUTE FUNCTION fail_write()`;
  const attempted = yield* attempts;
  const failed = yield* Effect.flip(
    observe(advance(), [connected], [route(at)], 0, 0)
  );
  assert.equal(failed._tag, "CaptureUnconfirmed");
  assert.equal((yield* attempts) - attempted, 1);
});

try {
  await Effect.runPromise(program.pipe(Effect.scoped, Effect.provide(pg)));
} finally {
  await rm(folder, { recursive: true, force: true });
}
