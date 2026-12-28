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

import { aliases } from "../src/aliases.ts";
import { predictWeek } from "../src/calibration.ts";
import { weekReport } from "../src/claude-weeks-view.ts";
import { capture, expire, initialize, readings } from "../src/collector.ts";
import { initializeGate } from "../src/delivery-gate.ts";
import { initialize as initializeIncidents } from "../src/incidents.ts";
import { buildPlan } from "../src/planning.ts";
import { latest } from "../src/queries.ts";
import { forecast } from "../src/runway.ts";
import { past, snapshot } from "./calibration-data.ts";
import { from, minute, provider, week } from "./planning-data.ts";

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

test.each(["watch_migrations", "watch_delivery_gate", "both"])(
  "a partial restore with %s cannot establish a new history scope",
  async (remaining) => {
    const db = databaseInMemory();
    const live = sqlClient().pipe(
      Layer.provide(
        db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
      )
    );
    await Effect.runPromise(
      Effect.gen(function* partialRestore() {
        const sql = yield* SqlClient.SqlClient;
        yield* initializeGate;
        if (remaining === "watch_delivery_gate") {
          yield* sql`DROP TABLE watch_migrations`;
        }
        if (remaining === "watch_migrations") {
          yield* sql`DROP TABLE watch_delivery_gate`;
        }
        const tables = sql`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'watch_%' ORDER BY name`;
        const before = yield* tables;
        assert.deepEqual(
          before,
          remaining === "both"
            ? [{ name: "watch_delivery_gate" }, { name: "watch_migrations" }]
            : [{ name: remaining }]
        );
        const outcome = yield* initialize.pipe(
          Effect.match({
            onFailure: (error) => error._tag,
            onSuccess: () => "created",
          })
        );
        assert.equal(outcome, "WatchUnavailable");
        assert.deepEqual(yield* tables, before);
      }).pipe(Effect.provide(live))
    );
  }
);

test("a valid history can reopen after the delivery migration", async () => {
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  await Effect.runPromise(
    Effect.gen(function* upgradeHistory() {
      const sql = yield* SqlClient.SqlClient;
      yield* initialize;
      const { pin } = yield* aliases;
      yield* capture([], { charges: [], streams: [] }, []);
      yield* initializeGate;
      yield* sql`UPDATE watch_delivery_gate SET blocked_until=120000`;
      yield* initialize;
      assert.equal((yield* aliases).pin, pin);
      assert.equal((yield* readings(0, Number.MAX_SAFE_INTEGER)).length, 1);
      assert.deepEqual(
        yield* sql`SELECT blocked_until FROM watch_delivery_gate`,
        [{ blocked_until: 120_000 }]
      );
    }).pipe(Effect.provide(live))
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

test("an unverified account cannot disappear behind a healthy sibling", async () => {
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* verifyPartial() {
        yield* initialize;
        yield* initializeIncidents;
        const clock = yield* TestClock.make();
        const timed = Effect.provideService(Clock.Clock, clock);
        const ok = { provider, account: "first", status: "connected" };
        const other = { ...ok, account: "second" };
        const disconnected = { ...other, status: "disconnected" };
        const cases = [
          [],
          [other, other],
          [{ ...other, status: "unknown_quota" }],
          [{ ...other, status: "missing_permission" }],
          [{ ...other, status: "unavailable" }],
          [{ ...other, method: "unavailable" }],
          [{ ...other, method: "unknown" }],
          [{ ...disconnected, method: "unavailable" }],
          [disconnected],
        ];
        for (const [index, caps] of cases.entries()) {
          const at = from - (index + 1) * minute;
          yield* clock.setTime(at);
          const routes = [ok, other].map(({ account }): Route => ({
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
                bucket: account,
                kind: "quota",
                unit: "tokens",
                limit: 100,
                remaining: 100,
                shared: false,
                observedAt: at,
                cadence: "fixed",
                periodMs: week,
                resetAt: from,
              },
            ],
          }));
          yield* capture(
            routes,
            { streams: [], charges: [] },
            [ok, ...caps],
            "regular"
          ).pipe(timed);
          const [sample] = yield* readings(at, at);
          assert.ok(sample);
          assert.equal(sample.routes.length, 2);
          assert.equal(sample.regular, true);
          const [first, second] = sample.routes;
          assert.equal(first?.healthy, true);
          assert.equal(second?.healthy, false);
          assert.deepEqual(second?.windows, []);
          assert.equal(
            second?.unavailable,
            caps[0] === disconnected ? undefined : true
          );
          assert.doesNotMatch(
            JSON.stringify(sample),
            /first|second|permission|unknown_quota/u
          );
          const visible = yield* latest.pipe(timed);
          assert.equal(visible.routes.length, caps[0] === disconnected ? 2 : 1);
          const status = forecast(provider, [sample], at);
          assert.deepEqual(visible.status.providers, [status]);
          assert.equal(status.healthy, 1);
          assert.equal(
            status.state,
            caps[0] === disconnected ? "learning" : "stale"
          );
          const history = past.history.map((row) =>
            row.at === at ? sample : row
          );
          const evidence = { ...past, history };
          const { projection, breaches } = buildPlan(evidence, [1]);
          assert.equal(breaches.size, 0);
          for (const stage of projection.stages) {
            assert.equal(stage.providers[0]?.quality, "learning");
            assert.equal(stage.providers[0]?.demand, null);
            assert.equal(stage.providers[0]?.required, null);
            assert.equal(stage.annualUsd, null);
          }
          assert.equal(
            predictWeek(evidence, provider, from, snapshot),
            undefined
          );
        }
      }).pipe(Effect.provide(live))
    )
  );
});

test("quota evidence is checked against the stored timestamp before the single insert", async ({
  onTestFinished,
}) => {
  const db = databaseInMemory();
  onTestFinished(() => {
    db.main.close();
  });
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* captureAtBoundary() {
        yield* initialize;
        const clock = yield* TestClock.make();
        const timed = Effect.provideService(Clock.Clock, clock);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE writes (at_ms BIGINT)`;
        yield* sql`CREATE TRIGGER count_read BEFORE INSERT ON watch_readings BEGIN INSERT INTO writes VALUES (NEW.at_ms); END`;
        const observed: number[] = [];
        const valid = (at: number) => {
          observed.push(at);
          return at < from;
        };
        const slot = { account: "one", provider, status: "connected" };
        const route: Route = {
          ...slot,
          model: "base",
          billing: "quota",
          restriction: null,
          aliases: [],
          connected: true,
          healthy: true,
          observedAt: from - 1,
          maxStreams: 1,
          windows: [],
        };
        for (const [at, cadence] of [
          [from - 1, "regular"],
          [from, "regular"],
          [from + 1, "extra"],
        ] as const) {
          yield* clock.setTime(at);
          yield* capture(
            [route],
            { charges: [], streams: [] },
            [slot],
            cadence,
            valid
          ).pipe(timed);
        }
        assert.deepEqual(observed, [from - 1, from, from + 1]);
        assert.equal((yield* sql`SELECT 1 FROM writes`).length, 3);
        const [fresh, ...expired] = yield* readings(from - 1, from + 1);
        assert.equal(fresh?.routes.length, 1);
        assert.deepEqual(expired, [
          { at: from, regular: true, unavailable: true, routes: [] },
          { at: from + 1, regular: false, unavailable: true, routes: [] },
        ]);
      })
    ).pipe(Effect.provide(live))
  );
});

test("a disconnected or unreadable slot keeps the time its capabilities were read", async () => {
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* datedStates() {
        yield* initialize;
        const clock = yield* TestClock.make();
        const timed = Effect.provideService(Clock.Clock, clock);
        const at = 1_800_000_000_000;
        const readAt = at - 30_000;
        const route: Route = {
          account: "one",
          aliases: [],
          billing: "quota",
          connected: true,
          healthy: true,
          maxStreams: 1,
          model: "base",
          observedAt: readAt - 5000,
          provider: "alpha",
          restriction: null,
          windows: [],
        };
        const routes = ["one", "two", "three"].map((account) => ({
          ...route,
          account,
        }));
        const rows = [
          { provider: "alpha", account: "one", status: "connected" },
          { provider: "alpha", account: "two", status: "disconnected" },
          { provider: "alpha", account: "three", status: "unavailable" },
        ];
        const empty = { charges: [], streams: [] };
        yield* clock.setTime(at);
        yield* capture(routes, empty, rows, "regular", undefined, readAt).pipe(
          timed
        );
        const [stored] = yield* readings(at, at);
        assert.equal(stored?.at, at);
        const stamps = stored?.routes.map((r) =>
          [r.connected, r.unavailable === true, r.observedAt].join(",")
        );
        assert.deepEqual(
          stamps?.toSorted((x, y) => x.localeCompare(y)),
          [
            `false,false,${readAt}`,
            `false,true,${readAt}`,
            `true,false,${readAt - 5000}`,
          ]
        );
        // A read time after the stored time, or one that is not a whole
        // non-negative number, proves nothing.
        for (const [offset, wrong] of [
          [1, at + 2],
          [2, Number.NaN],
          [3, 0.5],
          [4, -1],
        ] as const) {
          yield* clock.setTime(at + offset);
          yield* capture(routes, empty, rows, "extra", undefined, wrong).pipe(
            timed
          );
          assert.deepEqual(yield* readings(at + offset, at + offset), [
            { at: at + offset, regular: false, unavailable: true, routes: [] },
          ]);
        }
      })
    ).pipe(Effect.provide(live))
  );
});

test.each([true, false])(
  "a regular capture keeps Fable separate from the common week and conceals the bucket (reset reported %s)",
  async (dated) => {
    const db = databaseInMemory();
    const live = sqlClient().pipe(
      Layer.provide(
        db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
      )
    );
    await Effect.runPromise(
      Effect.gen(function* recordWeeks() {
        yield* initialize;
        const at = yield* Clock.currentTimeMillis;
        const account = "private-canary";
        const names = ["five_hour", "seven_day", "seven_day_fable"];
        const windows = names.map((name, i) => ({
          bucket: `${account}-${name}`,
          cadence: "fixed" as const,
          kind: "quota" as const,
          limit: 10_000,
          observedAt: at,
          periodMs: i === 0 ? 18_000_000 : week,
          remaining: i === 2 ? 0 : 9000,
          resetAt: dated
            ? Math.ceil(at / minute + (i + 1) * 60) * minute
            : null,
          shared: false,
          unit: "basis_points" as const,
        }));
        yield* capture(
          [
            {
              provider: "claude",
              account,
              windows,
              observedAt: at,
              aliases: [],
              billing: "quota",
              connected: true,
              healthy: true,
              maxStreams: 1,
              model: "claude-sonnet-4-6",
              restriction: null,
            },
          ],
          { charges: [], streams: [] },
          [{ provider: "claude", account, status: "connected" }],
          "regular"
        );
        const [stored] = yield* readings(at, yield* Clock.currentTimeMillis);
        assert.ok(stored);
        assert.doesNotMatch(JSON.stringify(stored), /private-canary/u);
        assert.deepEqual(
          stored.routes[0]?.windows.map((w) => [
            w.claudeWindow,
            w.remaining,
            w.resetAt,
          ]),
          windows.map((w, i) => [names[i], w.remaining, w.resetAt])
        );
        const report = weekReport(stored, stored.at);
        assert.deepEqual(report?.groups, [
          { accounts: 1, blocked: "fable", alternative: "sonnet" },
        ]);
        assert.deepEqual(report?.resets, [
          {
            accounts: 1,
            family: "fable",
            at: dated ? Math.ceil(at / minute) * minute + 180 * minute : null,
          },
        ]);
      }).pipe(Effect.provide(live))
    );
  }
);
