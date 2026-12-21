import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test, vi } from "vitest";

import {
  capture,
  DEFAULT_MAX_SAMPLE_GAP_MS,
  initialize,
  readings,
} from "../src/collector.ts";
import { monitorReadings } from "../src/monitor-readings.ts";
import { pageStatus } from "../src/page-status.ts";

test("a passive round keeps each slot's evidence time through the Health view", async ({
  onTestFinished,
}) => {
  const dir = await mkdtemp(path.join(tmpdir(), "watch-round-"));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "alias");
  await writeFile(file, randomBytes(32), { mode: 0o600 });
  vi.stubEnv("POOL_NAME", "example");
  vi.stubEnv("POOL_WATCH_ALIAS_FILE", file);
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  const at = 1_800_000_000_000;
  const limit = DEFAULT_MAX_SAMPLE_GAP_MS;
  const routes = ["one", "two", "three"].map((account) => ({
    account,
    provider: "alpha",
    model: "base",
    aliases: [],
    billing: "quota" as const,
    connected: true,
    healthy: true,
    maxStreams: 1,
    restriction: null,
    windows: [],
    observedAt: at - 50,
  }));
  const record = (old: number) =>
    capture(
      routes,
      { streams: [], charges: [] },
      [
        {
          provider: "alpha",
          account: "one",
          status: "connected",
          observedAt: at - 100,
        },
        {
          provider: "alpha",
          account: "two",
          status: "disconnected",
          observedAt: old,
        },
        {
          provider: "alpha",
          account: "three",
          status: "unavailable",
          observedAt: at - 300,
        },
      ],
      "regular",
      undefined,
      at
    );
  await Effect.runPromise(
    Effect.gen(function* round() {
      yield* initialize;
      yield* TestClock.setTime(at);
      yield* record(at - limit + 1);
      const history = yield* readings(at, at);
      const stamps = history[0]?.routes.map((row) => [
        row.connected,
        row.unavailable === true,
        row.observedAt,
      ]);
      assert.deepEqual(
        stamps?.toSorted((a, b) => Number(a[2]) - Number(b[2])),
        [
          [false, false, at - limit + 1],
          [false, true, at - 300],
          [true, false, at - 50],
        ]
      );
      const view = pageStatus({ history, now: at + 1, incidents: [] });
      assert.equal(view.providers[0]?.paid, 3);
      assert.equal(view.providers[0]?.healthy, 1);
      assert.equal(view.providers[0]?.provider, "alpha");
      assert.doesNotMatch(JSON.stringify(view), /observedAt|one|two|three/u);
      yield* TestClock.setTime(at + 1);
      yield* record(at - limit + 1);
      const stale = yield* readings(at, at + 1);
      assert.equal(stale[1]?.unavailable, true);
      assert.deepEqual(
        pageStatus({ history: stale, now: at + 1, incidents: [] }),
        view
      );
      assert.deepEqual(
        pageStatus({ history: stale, now: at + limit, incidents: [] })
          .providers,
        []
      );

      // A cold slot and a fresh connection with stale balances both
      // pause recovery. Neither can establish a disconnect.
      const tick = (cold: boolean, staleBalance: boolean, timeout: boolean) => {
        const second = timeout ? "unknown_quota" : "connected";
        return capture(
          routes.map((route, index) => ({
            ...route,
            ...(index === 0 &&
              cold && { connected: false, healthy: false, observedAt: 0 }),
            ...(index === 1 && timeout && { healthy: false }),
          })),
          { streams: [], charges: [] },
          routes.map(({ provider, account }, index) => ({
            provider,
            account,
            status:
              [cold ? "unavailable" : "connected", second, "connected"][
                index
              ] ?? "connected",
            method: index === 0 && cold ? "unavailable" : "loopback",
            observedAt: index === 0 && cold ? 0 : at,
          })),
          "regular",
          undefined,
          at,
          (route) => !staleBalance || route.account !== "two"
        );
      };
      for (const [index, timeout] of [false, true].entries()) {
        const now = at + 2 + index;
        yield* TestClock.setTime(now);
        yield* tick(true, !timeout, timeout);
        const sample = yield* readings(now, now);
        const rows = sample[0]?.routes;
        assert.equal(rows?.length, 3);
        assert.deepEqual(
          rows?.map((r) => [
            r.connected,
            r.healthy,
            r.unavailable === true,
            r.observedAt,
            r.windows.length,
          ]),
          [
            [false, false, true, 0, 0],
            [true, false, true, at, 0],
            [true, true, false, at - 50, 0],
          ]
        );
        const monitor = monitorReadings(sample, now);
        assert.equal(monitor.routes.length, 1);
        assert.equal(monitor.status.providers[0]?.state, "stale");
        const [provider] = pageStatus({
          history: sample,
          now,
          incidents: [],
        }).providers;
        assert.equal(provider?.paid, 3);
        assert.equal(provider?.healthy, 1);
      }
      yield* TestClock.setTime(at + 4);
      yield* tick(false, false, false);
      const recovered = yield* readings(at + 4, at + 4);
      assert.equal(
        pageStatus({ history: recovered, now: at + 4, incidents: [] })
          .providers[0]?.healthy,
        3
      );
      const cold = [
        {
          provider: "alpha",
          account: "one",
          status: "unavailable",
          method: "unavailable",
          observedAt: 0,
        },
      ];
      for (const [index, check] of [undefined, () => true].entries()) {
        const now = at + 5 + index;
        yield* TestClock.setTime(now);
        yield* capture(
          routes,
          { streams: [], charges: [] },
          cold,
          "regular",
          undefined,
          at,
          check
        );
        assert.equal((yield* readings(now, now))[0]?.unavailable, true);
      }
    }).pipe(Effect.provide(Layer.merge(live, TestClock.layer())))
  );
});
