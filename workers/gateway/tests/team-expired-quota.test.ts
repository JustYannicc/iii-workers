import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import { test, vi } from "vitest";
import { initialize, readings } from "watch/collector";

import { makeRouter } from "../src/routing/router.ts";
import { makeStore } from "../src/routing/store.ts";
import {
  operatorBalanceCurrent,
  sampleCheckedQuota,
} from "../src/team/checked-quota-sampling.ts";
import { nextCapture } from "../src/team/scheduled-quota.ts";
import { meter } from "./routing-meter.ts";
import { route } from "./team-dispatch-fixture.ts";
import { postgres } from "./team-postgres.ts";

const minute = 60_000;
const slot = {
  account: "one",
  inactive: false,
  provider: "gemini-api",
  service: true,
};
const model = "gemini-3.6-flash";
const snapshot = (observed: number) => [
  meter({ ...route, ...slot, model }, slot.account, observed),
];

test("each scheduled snapshot starts one second after the UTC minute rolls over", () => {
  for (let at = minute; at < minute * 2; at += 1) {
    const due = nextCapture(at);
    assert.equal(due % minute, 1000);
    assert.ok(due > at && due <= at + minute);
  }
});

test("a snapshot from the previous Gemini minute costs one regular capture", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "quota-"));
  const alias = path.join(dir, "alias");
  const pool = "example";
  try {
    writeFileSync(alias, randomBytes(32), { mode: 0o600 });
    vi.stubEnv("POOL_NAME", pool);
    vi.stubEnv("POOL_WATCH_ALIAS_FILE", alias);
    await Effect.runPromise(
      Effect.gen(function* expiredWindow() {
        yield* createLeaseTable;
        const token = yield* acquire(pool, randomUUID(), minute);
        yield* initialize;
        const start = nextCapture(Date.now());
        const options = {
          ...token,
          check: check(token),
          key: Redacted.make(randomUUID()),
          inventory: Effect.succeed(snapshot(start)),
          maxWaitMs: 1000,
          maxQueue: 2,
          pinMs: 1000,
          maxAgeMs: 120_000,
        };
        const router = makeRouter(options);
        const { current } = makeStore(options);
        yield* router.initialize;
        const declaration = Effect.succeed({
          schema: "pool-expected-inventory-v1",
          pool,
          validFrom: start,
          validUntil: start + 3 * minute,
          accounts: [
            {
              ...slot,
              bucket: "project",
              shared: true,
              models: [{ model, restricted: false }],
            },
          ],
        });
        for (const at of [start, start + minute, start + 2 * minute]) {
          yield* TestClock.setTime(at);
          // The balance is only 1,001 ms old but its reset is already past.
          const observed = at === start + minute ? at - 1001 : at;
          yield* sampleCheckedQuota(
            token,
            {
              config: { pool, slots: [slot], maxAgeMs: options.maxAgeMs },
              declaration,
              operatorInventory: true,
              current,
              router,
              inventory: Effect.succeed(snapshot(observed)),
              capabilities: Effect.succeed([
                {
                  ...slot,
                  method: "service" as const,
                  status: "connected" as const,
                  observedAt: observed,
                },
              ]),
            },
            "regular"
          );
        }
        const rows = yield* readings(start, start + 2 * minute);
        assert.deepEqual(
          rows.map((r) => r.routes.length),
          [1, 0, 1]
        );
        assert.deepEqual(rows[1], {
          at: start + minute,
          regular: true,
          unavailable: true,
          routes: [],
        });
      }).pipe(Effect.provide(Layer.merge(TestClock.layer(), postgres)))
    );
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a passive subscription balance must still be open on both clocks", () => {
  const resetAt = 180_000;
  const observedAt = resetAt - 5000;
  const subscription = {
    ...route,
    provider: "codex",
    observedAt,
    windows: route.windows.map((w) => ({ ...w, observedAt, resetAt })),
  };
  assert.ok(subscription.windows.length > 0);
  const fresh = (capture: number, database: number) =>
    operatorBalanceCurrent(subscription, capture, database, 120_000);
  assert.ok(fresh(resetAt - 1, resetAt - 1));
  assert.ok(!fresh(resetAt, resetAt - 1));
  assert.ok(!fresh(resetAt - 1, resetAt));
});
