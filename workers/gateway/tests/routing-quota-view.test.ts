import assert from "node:assert/strict";

import { Effect, Layer, Redacted, Result } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { routerWithStore } from "../src/routing/router.ts";
import { meter } from "./routing-meter.ts";
import { replayStore } from "./routing-shadow.ts";
import { route } from "./team-dispatch-fixture.ts";

const now = 1_800_000_001_000;
const restriction = {
  organization: "x",
  workspace: "x",
  project: "x",
  product: "x",
  group: "x",
  expiresAt: now + 1,
};
const inventories = (seed: number) => {
  const slots = 1 + (seed % 5);
  const rows: Route[] = Array.from({ length: slots }, (_, i) =>
    ["off", "base", "other"].map((model, j) => ({
      ...route,
      model,
      account: `slot-${i}`,
      provider: i % 2 ? "synthetic" : "other",
      restriction: (seed + i + j) % 5 === 0 ? restriction : null,
      windows: route.windows.map((w) => ({
        ...w,
        bucket: `bucket-${i}`,
        observedAt: now,
        resetAt: now + 60_000,
      })),
    }))
  ).flat();
  const paid = meter({ ...route, provider: "gemini-api" }, "paid", now);
  const inactive = seed % 3 === 0;
  rows.push({ ...paid, inactive, connected: !inactive, healthy: !inactive });
  if (seed % 7 === 0) {
    rows.push(paid);
  }
  if (seed % 11 === 0) {
    rows.push({ ...paid, account: "broken", windows: [] });
  }
  if (seed % 13 === 0) {
    rows.push({ ...route, provider: "*" });
  }
  return seed % 2 ? rows.toReversed() : rows;
};

test("quotaView agrees with the original per-route checks across providers and policy revisions", async () => {
  const environment = Layer.merge(
    TestClock.layer(),
    sqlLayer({ dialect: "postgres" }).pipe(Layer.provide(testLayer()))
  );
  await Effect.runPromise(
    Effect.gen(function* compare() {
      yield* TestClock.setTime(now);
      let accepted = 0;
      let refused = 0;
      for (let seed = 0; seed < 200; seed += 1) {
        const rows = inventories(seed);
        const options = {
          pool: "test",
          generation: 1,
          maxWaitMs: 10,
          maxQueue: 2,
          pinMs: 5000,
          maxAgeMs: 60_000,
          key: Redacted.make("synthetic"),
          check: Effect.void,
          inventory: Effect.succeed(rows),
          inactiveAccounts: seed % 3 === 0 ? ["paid"] : [],
        };
        const store = replayStore(options);
        const router = routerWithStore(options, store);
        for (const revision of [1, 2]) {
          if (revision === 2) {
            yield* store.update((state) =>
              Effect.succeed([
                { ...state, revision, exclusions: [] },
                undefined,
              ] as const)
            );
          }
          // The unoptimized path still runs the original verifiedState and
          // enabledIn for every route. Freeze state and time across the reads.
          const previous = Effect.gen(function* oracle() {
            yield* router.verifyInventory(rows);
            const { generation, exclusions } = yield* store.current;
            return {
              pool: options.pool,
              maxAgeMs: options.maxAgeMs,
              policy: { generation, revision, exclusions },
              enabled: yield* router.enabled(rows),
              snapshot: yield* router.snapshot,
            };
          });
          const expected = yield* Effect.result(previous);
          const actual = yield* Effect.result(router.quotaView(rows));
          if (Result.isFailure(expected)) {
            refused += 1;
            assert.ok(Result.isFailure(actual));
            assert.deepEqual(actual.failure, expected.failure);
          } else {
            accepted += 1;
            assert.ok(Result.isSuccess(actual));
            assert.deepEqual(actual.success, expected.success);
            assert.ok(
              actual.success.enabled.every(
                (r, i) => r === expected.success.enabled[i]
              )
            );
          }
        }
      }
      assert.ok(accepted > 200 && refused > 50);
    }).pipe(Effect.provide(environment))
  );
});
