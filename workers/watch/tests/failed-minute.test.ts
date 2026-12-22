import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { initialize as initializeLedger } from "ledger/ingest";
import { afterAll, onTestFinished, test } from "vitest";

import { aliases, initializeHistory } from "../src/aliases.ts";
import { encodeCapture } from "../src/capture-layout.ts";
import { capture, captureUnavailable, readings } from "../src/collector.ts";
import { readForecastTier } from "../src/forecast-size.ts";
import { setup } from "../src/monitor.ts";
import {
  plan,
  readPageStatus,
  readProject,
  readStatus,
} from "../src/queries.ts";
import { ranks } from "../src/reading-order.ts";
import { route } from "./claude-data.ts";
import {
  at,
  captureMinute,
  directory,
  healthFile,
  pool,
  task,
  tick,
  timed,
} from "./support/monitor-history.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

const template = await startPostgres();
afterAll(async () => {
  await template.close();
  rmSync(directory, { recursive: true, force: true });
});

const fixture = async () => {
  const db = await template.clone();
  onTestFinished(async () => {
    await db.close();
  });
  const run = async <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    await Effect.runPromise(effect.pipe(Effect.provide(pgliteClient(db))));
  const token = await run(
    Effect.gen(function* tables() {
      yield* createLeaseTable;
      yield* initializeHistory;
      return yield* acquire(pool, randomUUID(), 120_000);
    })
  );
  const monitor = { ...task(token), inventory: undefined };
  await run(setup(monitor));
  return {
    run,
    good: async (minute: number) => {
      await run(captureMinute(token, minute));
    },
    fail: async (minute: number) => {
      await run(timed(at(minute), captureUnavailable(token, "regular")));
    },
    check: async (elapsed: number) => {
      const now = at(0) + elapsed;
      const alarms = await run(
        Effect.gen(function* evaluate() {
          yield* tick(monitor, now);
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{
            healthy_samples: number;
          }>`SELECT healthy_samples FROM watch_incidents WHERE provider='pool' AND kind='heartbeat' AND state='open'`;
        })
      );
      const file: unknown = JSON.parse(readFileSync(healthFile, "utf-8"));
      return { file, heartbeat: alarms.map((r) => r.healthy_samples) };
    },
  };
};

const flags = (elapsed: number, healthy: boolean) => ({
  checkedAt: at(0) + elapsed,
  healthy,
  deliveryFailed: false,
});

test("a failed regular capture between successes behaves like an absent minute", async () => {
  const { good, fail, check } = await fixture();
  await good(0);
  await check(15_000);
  const absent = await check(75_000);
  assert.deepEqual(absent, { file: flags(75_000, true), heartbeat: [] });
  await fail(1);
  assert.deepEqual(await check(75_000), absent);
  await good(2);
  assert.deepEqual(await check(135_000), {
    file: flags(135_000, true),
    heartbeat: [],
  });
});

test("the last measured success expires at exactly 120 seconds", async () => {
  const { good, fail, check } = await fixture();
  await good(0);
  await fail(1);
  assert.deepEqual(await check(119_999), {
    file: flags(119_999, true),
    heartbeat: [],
  });
  await fail(2);
  assert.deepEqual(await check(120_000), {
    file: flags(120_000, false),
    heartbeat: [0],
  });
  assert.deepEqual(await check(121_000), {
    file: flags(121_000, false),
    heartbeat: [0],
  });
});

test("a failure neither repeats nor resets a recovery observation", async () => {
  const { good, fail, check } = await fixture();
  await fail(0);
  const opened = await check(15_000);
  assert.deepEqual(opened.heartbeat, [0]);
  await good(1);
  const first = await check(75_000);
  assert.deepEqual(first.heartbeat, [1]);
  const absent = await check(135_000);
  assert.deepEqual(absent.heartbeat, [1]);
  await fail(2);
  assert.deepEqual(await check(135_000), absent);
  await good(3);
  const second = await check(195_000);
  assert.deepEqual(second.heartbeat, [2]);
  await good(4);
  const closed = await check(255_000);
  assert.deepEqual(closed.heartbeat, []);
});

test("admin status, page input and stored history keep the failed minute", async () => {
  const { good, fail, check, run } = await fixture();
  await good(0);
  await fail(1);
  await check(75_000);
  const now = at(0) + 75_000;
  const admin = await run(timed(now, readStatus()));
  const planning = {
    expiresAt: now + 60_000,
    timing: "size",
    storage: false,
  } as const;
  assert.equal(admin.planning, undefined);
  assert.deepEqual(
    await run(
      timed(
        now,
        readStatus(() => planning)
      )
    ),
    { ...admin, planning }
  );
  assert.equal(admin.asOf, at(1));
  assert.deepEqual(admin.providers, []);
  const page = await run(timed(now, readPageStatus()));
  const stored = await run(readings(at(0), now));
  assert.equal(stored.length, 2);
  assert.deepEqual(stored[1], {
    at: at(1),
    regular: true,
    unavailable: true,
    routes: [],
  });
  assert.deepEqual(page.history, stored);
});

test("an explicitly empty inventory is never a failed read or a measured success", async () => {
  const { good, fail, check, run } = await fixture();
  await good(0);
  await run(
    timed(
      at(0) + 30_000,
      capture([], { streams: [], charges: [] }, [], "regular")
    )
  );
  const empty = await check(45_000);
  assert.deepEqual(empty.heartbeat, [0]);
  await fail(1);
  assert.deepEqual(await check(75_000), {
    file: flags(75_000, false),
    heartbeat: [0],
  });
});

const planningTables = Effect.gen(function* planningTables() {
  const sql = yield* SqlClient.SqlClient;
  yield* initializeLedger;
  yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, NULL::bigint AS cutoff`;
  yield* sql`CREATE TABLE access_enrollment(team TEXT, at_ms BIGINT, enrolled INTEGER)`;
  yield* sql`INSERT INTO access_enrollment VALUES ('example', 0, 4)`;
});

const recordInventory = (time: number, count: number) =>
  Effect.gen(function* record() {
    const sql = yield* SqlClient.SqlClient;
    const names = yield* aliases;
    const routes = Array.from({ length: Math.ceil(count / 6) }, (_, i) =>
      route(
        time,
        Array.from({ length: Math.min(6, count - i * 6) }, () => 0),
        `account-${i}`,
        "opus",
        at(0)
      )
    );
    const payload = encodeCapture({ at: time, regular: true, routes });
    const proof = names.order.seal(time, payload, ranks(routes));
    yield* sql`INSERT INTO watch_readings(at_ms,payload,proof) VALUES (${time},${payload},${proof})`;
  });

test("a 68-window admission cannot project against a new 94-window snapshot", async () => {
  const { check, run } = await fixture();
  await run(planningTables);
  await run(recordInventory(at(0), 68));
  // The first monitor tick persists the policy used by page reads.
  await check(15_000);
  const admittedAt = at(0) + 15_000;
  const tier = await run(timed(admittedAt, readForecastTier));
  const admittedThrough = tier?.windows;
  assert.equal(admittedThrough, 68);
  const original = await run(
    timed(admittedAt, readProject({ teamSizes: [50], admittedThrough }))
  );
  assert.equal(original.asOf, at(0));
  await run(recordInventory(at(1), 94));
  const latest = await run(timed(at(1), readForecastTier));
  const current = latest?.windows;
  assert.equal(current, 94);
  const failure = await run(
    timed(at(1), Effect.flip(readProject({ teamSizes: [50], admittedThrough })))
  );
  assert.equal(failure._tag, "WatchUnavailable");
  const valid = await run(
    timed(at(1), readProject({ teamSizes: [35], admittedThrough: current }))
  );
  assert.equal(valid.asOf, at(1));
});

test("budget and reserve use the same capture as a delayed check, while the public projection keeps the failure", async () => {
  const { good, fail, check, run } = await fixture();
  await run(planningTables);
  await good(0);
  await fail(1);
  await check(75_000);
  const input = { teamSizes: [] };
  const now = at(0) + 75_000;
  const forecast = await run(timed(now, plan(input, "scheduled")));
  assert.equal(forecast.projection.asOf, at(0));
  const report = await run(timed(now, readProject(input)));
  assert.equal(report.asOf, at(1));
  const expired = await run(timed(at(2), plan(input, "scheduled")));
  assert.equal(expired.projection.asOf, at(1));
});
