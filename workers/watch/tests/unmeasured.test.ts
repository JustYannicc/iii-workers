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

import { published } from "../src/capacity-forecast.ts";
import { capture, initialize, readings } from "../src/collector.ts";
import { monitorReadings } from "../src/monitor-readings.ts";
import { pageStatus } from "../src/page-status.ts";
import { buildPlan } from "../src/planning.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "../src/readings.ts";
import { from, training } from "./planning-data.ts";

test("slot counts survive history without changing measured inventory, alarms or forecasts", async ({
  onTestFinished,
}) => {
  const dir = await mkdtemp(path.join(tmpdir(), "unmeasured-"));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "alias");
  await writeFile(file, randomBytes(32), { mode: 0o600 });
  vi.stubEnv("POOL_NAME", "example");
  vi.stubEnv("POOL_WATCH_ALIAS_FILE", file);
  const live = sqlClient().pipe(
    Layer.provide(
      databaseInMemory().layer.pipe(
        Layer.provideMerge(testLayer({ name: "watch" }))
      )
    )
  );
  const measured = ["codex", "codex", "claude"].map((provider, index) => ({
    account: `account-${index}`,
    provider,
    model: "base",
    aliases: [],
    billing: "quota" as const,
    connected: true,
    healthy: true,
    maxStreams: 1,
    observedAt: from,
    restriction: null,
    windows: [
      {
        bucket: `balance-${index}`,
        kind: "quota" as const,
        unit: "tokens" as const,
        limit: 50,
        remaining: 50,
        observedAt: from,
        periodMs: 86_400_000,
        resetAt: from + 86_400_000,
        shared: false,
      },
    ],
  }));
  const [first] = measured;
  assert.ok(first);
  const inert = {
    ...first,
    provider: "google-ultra",
    account: "private-name",
    connected: false,
    healthy: false,
    windows: [],
  };
  const supported = measured.map(({ account, provider }) => ({
    account,
    provider,
    status: "connected",
    observedAt: from,
  }));
  const slot = {
    provider: inert.provider,
    account: inert.account,
    status: "unsupported",
    method: "unavailable",
    observedAt: from,
  };
  const snapshot = { charges: [], streams: [] };
  const history = await Effect.runPromise(
    Effect.gen(function* record() {
      yield* initialize;
      yield* TestClock.setTime(from);
      yield* capture(measured, snapshot, supported, "regular");
      yield* TestClock.setTime(from + 1);
      yield* capture(
        [...measured, inert, { ...inert, model: "second" }],
        snapshot,
        [...supported, slot],
        "regular"
      );
      yield* TestClock.setTime(from + 2);
      yield* capture(
        measured,
        snapshot,
        [
          ...supported,
          slot,
          { ...slot, account: "other" },
          { ...slot, account: "third", provider: "meta" },
        ],
        "regular"
      );
      return yield* readings(from, from + 2);
    }).pipe(Effect.provide(Layer.merge(live, TestClock.layer())))
  );
  const [plain, mixed, multiple] = history;
  assert.ok(plain && mixed && multiple);
  assert.deepEqual(mixed.routes, plain.routes);
  assert.equal(plain.unmeasured, undefined);
  assert.deepEqual(mixed.unmeasured, [{ provider: "google-ultra", slots: 1 }]);
  assert.deepEqual(multiple.unmeasured, [
    { provider: "google-ultra", slots: 2 },
    { provider: "meta", slots: 1 },
  ]);
  assert.doesNotMatch(JSON.stringify(mixed), /private-name/u);
  assert.equal(
    pageStatus({
      history,
      now: multiple.at + DEFAULT_MAX_SAMPLE_GAP_MS,
      incidents: [],
    }).unmeasured,
    undefined
  );
  const baseline = { ...plain, at: mixed.at };
  assert.deepEqual(
    monitorReadings([mixed], mixed.at),
    monitorReadings([baseline], mixed.at)
  );
  for (const priced of [false, true]) {
    const policy = {
      ...training.policy,
      prices: priced
        ? [
            {
              provider: "google-ultra",
              priceAsOf: from,
              fixedMonthlyUsd: 0,
              monthlyUsdPerAccount: 25,
            },
          ]
        : [],
    };
    const forecast = (row: typeof mixed) => {
      const { projection, breaches } = buildPlan(
        { ...training, now: mixed.at, policy, history: [row] },
        [1]
      );
      assert.ok(!breaches.has("google-ultra"));
      return Effect.runSync(published(projection));
    };
    const result = forecast(mixed);
    assert.deepEqual(result, forecast(baseline));
    for (const stage of result.stages) {
      const plan = stage.providers.find((p) => p.provider === "google-ultra");
      if (!priced) {
        assert.equal(plan, undefined);
        continue;
      }
      assert.equal(plan?.quality, "learning");
      assert.equal(plan.required, null);
      assert.equal(plan.additional, null);
      assert.equal(plan.monthlyUsd, null);
    }
  }
});
