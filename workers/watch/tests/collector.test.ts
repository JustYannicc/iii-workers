import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Clock, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import type { Route } from "pool-routing";
import { beforeEach, test, vi } from "vitest";

import { aliases } from "../src/aliases.ts";
import { capture, expire, initialize, readings } from "../src/collector.ts";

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

test("keeps only eligible routes, current reservations and no principal or aliases", async () => {
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  const result = await Effect.runPromise(
    Effect.gen(function* example() {
      yield* initialize;
      const at = yield* Clock.currentTimeMillis;
      const route: Route = {
        account: "one",
        aliases: ["alias-canary"],
        billing: "quota",
        connected: true,
        healthy: true,
        maxStreams: 4,
        model: "base",
        observedAt: at,
        provider: "alpha",
        restriction: null,
        windows: [
          {
            bucket: "daily",
            kind: "quota",
            limit: 100,
            observedAt: at,
            periodMs: 86_400_000,
            remaining: 50,
            resetAt: at + 10_000,
            shared: false,
            unit: "tokens",
          },
        ],
      };
      const restricted = {
        ...route,
        account: "private-canary",
        restriction: {
          expiresAt: at + 1000,
          group: "g",
          organization: "o",
          product: "a",
          project: "p",
          workspace: "w",
        },
      };
      const charge = {
        provider: "alpha",
        bucket: "daily",
        amount: 12,
        metered: false,
        unit: "tokens" as const,
        resetAt: at + 10_000,
      };
      const inactive = { ...route, account: "inactive-canary", inactive: true };
      yield* capture(
        [route, inactive, restricted, { ...route, account: "other-canary" }],
        {
          charges: [
            { ...charge, settledAt: at - 1 },
            { ...charge, metered: true, settledAt: at - 5 },
            { ...charge, settledAt: null },
          ],
          streams: [
            {
              provider: "alpha",
              account: "one",
              count: 1,
              retryAt: at + 60_000,
            },
          ],
        },
        [
          { provider: "alpha", account: "one", status: "connected" },
          {
            provider: "alpha",
            account: "inactive-canary",
            status: "connected",
          },
          { provider: "alpha", account: "private-canary", status: "connected" },
          { provider: "alpha", account: "other-canary", status: "unsupported" },
        ]
      );
      const through = yield* Clock.currentTimeMillis;
      const observed = yield* readings(at, through);
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql`SELECT * FROM watch_readings`;
      assert.doesNotMatch(JSON.stringify(rows), /"one"|daily|canary/u);
      const names = yield* aliases;
      assert.equal(
        observed[0]?.routes[0]?.account,
        names.account("alpha", "one")
      );
      assert.equal(
        observed[0]?.routes[0]?.windows[0]?.bucket,
        names.bucket("alpha", "daily")
      );
      yield* expire(through + 1);
      return { observed, rest: yield* readings(at, through) };
    }).pipe(Effect.provide(live))
  );
  assert.deepEqual(result.rest, []);
  const routes = result.observed[0]?.routes;
  assert.equal(routes?.length, 1);
  assert.equal(routes?.[0]?.healthy, false);
  assert.equal(routes?.[0]?.streams, 1);
  assert.equal(routes?.[0]?.windows[0]?.reserved, 12);
  assert.equal(routes?.[0]?.windows[0]?.remaining, 38);
  assert.ok(!JSON.stringify(result).includes("canary"));
});

test("retiring a key keeps its project spend and pending reservations on the remaining route", async () => {
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  const result = await Effect.runPromise(
    Effect.gen(function* recordProject() {
      yield* initialize;
      const at = yield* Clock.currentTimeMillis;
      const window = {
        bucket: "shared-budget",
        kind: "spend" as const,
        unit: "micros" as const,
        shared: true,
        limit: 100,
        remaining: 100,
        observedAt: at,
        resetAt: at + 60_000,
        periodMs: 86_400_000,
        cadence: "fixed" as const,
      };
      const route: Route = {
        account: "one",
        provider: "alpha",
        billing: "metered",
        model: "base",
        maxStreams: 3,
        aliases: [],
        restriction: null,
        connected: true,
        healthy: true,
        observedAt: at,
        windows: [window],
      };
      const retired = {
        ...route,
        account: "retired",
        inactive: true,
        connected: false,
        healthy: false,
      };
      const debit = {
        provider: route.provider,
        bucket: window.bucket,
        metered: true,
        resetAt: window.resetAt,
        unit: window.unit,
      };
      yield* capture(
        [route, retired],
        {
          streams: [],
          charges: [
            { ...debit, amount: 40, settledAt: at - 20_000 },
            { ...debit, amount: 15, settledAt: null },
          ],
        },
        [
          {
            provider: route.provider,
            account: route.account,
            status: "connected",
          },
          {
            provider: route.provider,
            account: retired.account,
            status: "inactive",
          },
        ]
      );
      return yield* readings(at, yield* Clock.currentTimeMillis);
    }).pipe(Effect.provide(live))
  );
  assert.equal(result[0]?.routes.length, 1);
  const reading = result[0]?.routes[0]?.windows[0];
  assert.equal(reading?.remaining, 60);
  assert.equal(reading?.reserved, 15);
});

test("disconnected capability overrides an old healthy route and retired buckets remain subject to validation", async () => {
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  const result = await Effect.runPromise(
    Effect.gen(function* verifyInventory() {
      yield* initialize;
      const at = yield* Clock.currentTimeMillis;
      const route: Route = {
        account: "one",
        provider: "alpha",
        billing: "quota",
        model: "base",
        maxStreams: 3,
        aliases: [],
        restriction: null,
        connected: true,
        healthy: true,
        observedAt: at,
        windows: [],
      };
      const project: Route = {
        ...route,
        provider: "beta",
        billing: "metered",
        windows: [
          {
            bucket: "spend",
            shared: true,
            unit: "micros",
            kind: "spend",
            observedAt: at,
            periodMs: 60_000,
            resetAt: at + 10_000,
            remaining: 100,
            limit: 100,
            cadence: "fixed",
          },
        ],
      };
      const retired = {
        ...project,
        account: "two",
        inactive: true,
        connected: false,
        healthy: false,
        windows: project.windows.map((w) => ({ ...w, bucket: "different" })),
      };
      yield* capture([route, project, retired], { streams: [], charges: [] }, [
        { provider: "alpha", account: "one", status: "disconnected" },
        { provider: "beta", account: "one", status: "connected" },
        { provider: "beta", account: "two", status: "inactive" },
      ]);
      return yield* readings(at, yield* Clock.currentTimeMillis);
    }).pipe(Effect.provide(live))
  );
  assert.deepEqual(
    result[0]?.routes.map((r) => [r.provider, r.connected, r.healthy]),
    [
      ["alpha", false, false],
      ["beta", true, false],
    ]
  );
});

test("a missing scope, a different pool and a damaged proof block history", async () => {
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  await Effect.runPromise(
    Effect.gen(function* privateHistory() {
      const sql = yield* SqlClient.SqlClient;
      const all = readings(0, Number.MAX_SAFE_INTEGER);
      const write = capture([], { charges: [], streams: [] }, []);
      yield* initialize;
      yield* write;
      vi.stubEnv("POOL_NAME", "other");
      yield* Effect.flip(initialize);
      yield* Effect.flip(write);
      yield* Effect.flip(all);
      yield* Effect.flip(expire(Number.MAX_SAFE_INTEGER));
      vi.stubEnv("POOL_NAME", "example");
      assert.equal((yield* all).length, 1);
      yield* sql`UPDATE watch_readings SET proof='invalid'`;
      yield* Effect.flip(all);
      yield* sql`DELETE FROM watch_alias_scope`;
      yield* Effect.flip(initialize);
      yield* Effect.flip(write);
    }).pipe(Effect.provide(live))
  );
});
