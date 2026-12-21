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
    }).pipe(Effect.provide(Layer.merge(live, TestClock.layer())))
  );
});
