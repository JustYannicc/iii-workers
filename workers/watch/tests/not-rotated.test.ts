import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Clock, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import type { Route } from "pool-routing";
import { beforeEach, test, vi } from "vitest";

import { capture, initialize, readings } from "../src/collector.ts";
import { initialize as initializeIncidents } from "../src/incidents.ts";
import { pageStatus } from "../src/page-status.ts";
import { latest } from "../src/queries.ts";
import { replayPosition } from "../src/reading-order.ts";

beforeEach(async ({ onTestFinished }) => {
  const folder = await mkdtemp(path.join(tmpdir(), "watch-"));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(folder, { recursive: true, force: true });
  });
  const file = path.join(folder, "input");
  await writeFile(file, randomBytes(32), { mode: 0o600 });
  vi.stubEnv("POOL_NAME", "example");
  vi.stubEnv("POOL_WATCH_ALIAS_FILE", file);
});

const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;
// On a quarter boundary, so the minutes include three consecutive closes.
const start = Math.floor(1_797_000_000_000 / (15 * MINUTE)) * 15 * MINUTE;
const minutes = 50;

// One provider with a single account, one with two. Each changing slot is
// the account a refused drain would mark.
const slots = [
  { provider: "solo", account: "only" },
  { provider: "pair", account: "first" },
  { provider: "pair", account: "second" },
];
const changing = new Set(["only", "second"]);

const inventory = (at: number, index: number): Route[] =>
  slots.map(({ provider, account }) => ({
    provider,
    account,
    model: "base",
    aliases: [],
    restriction: null,
    connected: true,
    healthy: true,
    observedAt: at,
    billing: "quota",
    maxStreams: 2,
    windows: [
      {
        bucket: `${account}-bucket`,
        kind: "quota",
        unit: "tokens",
        limit: 1000,
        remaining: 1000 - 3 * index,
        shared: false,
        observedAt: at,
        cadence: "fixed",
        periodMs: WEEK,
        resetAt: start + WEEK,
      },
    ],
  }));

// Record the same inventory every minute, with the changing slots reported
// under `status`, then read back every stored row and the published view.
const run = async (status: string) => {
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  return await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* record() {
        yield* initialize;
        yield* initializeIncidents;
        const clock = yield* TestClock.make();
        const timed = Effect.provideService(Clock.Clock, clock);
        for (let index = 0; index < minutes; index += 1) {
          const at = start + index * MINUTE;
          yield* clock.setTime(at);
          const capabilities = slots.map(({ provider, account }) => ({
            provider,
            account,
            method: "loopback",
            status: changing.has(account) ? status : "connected",
          }));
          yield* capture(
            inventory(at, index),
            { streams: [], charges: [] },
            capabilities,
            "regular",
            undefined,
            at
          ).pipe(timed);
        }
        const sql = yield* SqlClient.SqlClient;
        // The proof is sealed with a fresh nonce on every write, so compare
        // what it seals instead: the order each reading opens to.
        const rows = yield* sql<{
          at_ms: number;
          payload: string;
        }>`SELECT at_ms, payload FROM watch_readings ORDER BY at_ms`;
        // readPageStatus needs PostgreSQL; this builds its input the same way,
        // from the stored regular readings, with no incidents open.
        const now = start + (minutes - 1) * MINUTE + 30_000;
        yield* clock.setTime(now);
        const history = yield* readings(start, now);
        const order = history.map((row) => row.routes.map(replayPosition));
        const view = pageStatus({ history, now, incidents: [] });
        // The monitor's view feeds the forecast and incidents.
        const monitor = yield* latest.pipe(timed);
        return { rows, order, view, monitor };
      }).pipe(Effect.provide(live))
    )
  );
};

test("a slot that could not rotate stores and publishes exactly what a connected slot does", async () => {
  const connected = await run("connected");
  const notRotated = await run("not_rotated");
  assert.equal(connected.rows.length, minutes);
  // The same sample is stored, byte for byte, with its sealed order.
  assert.equal(JSON.stringify(notRotated.rows), JSON.stringify(connected.rows));
  assert.deepEqual(notRotated.order, connected.order);
  assert.doesNotMatch(JSON.stringify(notRotated.rows), /rotat/u);
  // watch::status answers from those rows: every field is the same,
  // healthy and level included, for the one-account provider too.
  assert.equal(JSON.stringify(notRotated.view), JSON.stringify(connected.view));
  assert.equal(
    JSON.stringify(notRotated.monitor),
    JSON.stringify(connected.monitor)
  );
  const healthy = Object.fromEntries(
    connected.view.providers.map((p) => [p.provider, p.healthy])
  );
  assert.deepEqual(healthy, { pair: 2, solo: 1 });
  const levels = Object.fromEntries(
    connected.view.providers.map((p) => [p.provider, p.level])
  );
  assert.deepEqual(levels, { pair: "tight", solo: "tight" });
  assert.equal(connected.order[0]?.length, slots.length);
});

test("a slot that is unavailable still drops out, so the comparison above can fail", async () => {
  const connected = await run("connected");
  const unavailable = await run("unavailable");
  assert.notEqual(
    JSON.stringify(unavailable.view),
    JSON.stringify(connected.view)
  );
  const healthy = Object.fromEntries(
    unavailable.view.providers.map((p) => [p.provider, p.healthy])
  );
  assert.deepEqual(healthy, { pair: 1, solo: 0 });
  const levels = Object.fromEntries(
    unavailable.view.providers.map((p) => [p.provider, p.level])
  );
  assert.deepEqual(levels, { pair: "tight", solo: "unknown" });
});
