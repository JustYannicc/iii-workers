import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { RoutingError } from "../src/routing/router.ts";
import {
  serviceProbe,
  matchesInventory,
  vaultProbe,
} from "../src/team/readiness.ts";

const slots = [
  { account: "active", provider: "codex", service: false, inactive: false },
  { account: "retired", provider: "gemini-api", service: true, inactive: true },
];

const retired: Route = {
  account: "retired",
  provider: "gemini-api",
  model: "gemini-3.6-flash",
  aliases: [],
  billing: "metered",
  restriction: null,
  maxStreams: 1,
  observedAt: 0,
  inactive: true,
  healthy: false,
  connected: false,
  windows: [],
};

test("retired slots are required for accounting and cannot be reported as serving", () => {
  const active: Route = {
    ...retired,
    provider: "codex",
    model: "one",
    billing: "quota",
    account: "active",
    inactive: false,
    connected: true,
    healthy: true,
  };
  assert.ok(matchesInventory(slots, [active, retired], false));
  assert.ok(matchesInventory(slots, [retired], true));
  assert.ok(!matchesInventory(slots, [active], false));
  assert.ok(!matchesInventory(slots, [active, retired], true));
  for (const invalid of [
    { inactive: false },
    { healthy: true },
    { connected: true },
    { account: "other" },
    { provider: "codex" },
    { aliases: ["other"] },
    { model: "other" },
    { billing: "quota" as const },
  ]) {
    assert.ok(!matchesInventory(slots, [{ ...retired, ...invalid }], true));
  }
  // A slot reported twice is not the configured inventory.
  assert.ok(!matchesInventory(slots, [retired, retired], true));
});

test("accounting that never answers leaves the probe not ready at its bound", async () => {
  const pending = Promise.withResolvers<readonly Route[]>();
  const probe = vaultProbe(
    slots,
    { accounting: async () => await pending.promise },
    { verifyInventory: () => Effect.void },
    Effect.void
  );
  const result = await Effect.runPromise(
    Effect.gen(function* bounded() {
      const fiber = yield* Effect.forkChild(probe);
      yield* TestClock.adjust(4999);
      assert.equal(fiber.pollUnsafe(), undefined);
      yield* TestClock.adjust(1);
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(result, false);
});

test("each readiness check requires restored grants, matching slots and authorized accounting windows", async () => {
  let trusted = false;
  let grants = false;
  let available = true;
  let permitted = false;
  let rows: readonly Route[] = [];
  const probe = vaultProbe(
    slots,
    {
      accounting: async () =>
        await Effect.runPromise(
          available ? Effect.succeed(rows) : Effect.fail("offline")
        ),
    },
    {
      verifyInventory: (received) => {
        assert.deepEqual(received, [retired]);
        return permitted
          ? Effect.void
          : Effect.fail(
              new RoutingError({ reason: "unavailable", retryAfterSeconds: 1 })
            );
      },
    },
    Effect.suspend(() =>
      trusted && grants ? Effect.void : Effect.fail("untrusted")
    )
  );
  assert.equal(await Effect.runPromise(probe), false);
  trusted = true;
  grants = true;
  assert.equal(await Effect.runPromise(probe), false);
  rows = [retired];
  assert.equal(await Effect.runPromise(probe), false);
  permitted = true;
  assert.equal(await Effect.runPromise(probe), true);
  trusted = false;
  assert.equal(await Effect.runPromise(probe), false);
  trusted = true;
  assert.equal(await Effect.runPromise(probe), true);
  grants = false;
  assert.equal(await Effect.runPromise(probe), false);
  grants = true;
  available = false;
  assert.equal(await Effect.runPromise(probe), false);
});

test("service readiness requires a live Access check even after a prior success", async () => {
  let serving = false;
  let checks = 0;
  const access = {
    ready: async () => {
      checks += 1;
      if (checks === 1) {
        throw new Error("offline");
      }
      return await Promise.resolve(serving);
    },
  };
  const probe = serviceProbe(Effect.succeed(true), access);
  assert.equal(await Effect.runPromise(probe), false);
  serving = true;
  assert.equal(await Effect.runPromise(probe), true);
  serving = false;
  assert.equal(await Effect.runPromise(probe), false);
  serving = true;
  assert.equal(await Effect.runPromise(probe), true);
  assert.equal(
    await Effect.runPromise(serviceProbe(Effect.succeed(false), access)),
    false
  );
  assert.equal(checks, 4);
});

test("a stop during the wait before Access readiness asks Access nothing", async () => {
  let asked = 0;
  let stopped = false;
  const access = {
    ready: async () => {
      asked += 1;
      return await Promise.resolve(true);
    },
  };
  // The owner stops while the vault and accounting wait is still running.
  const restored = Effect.sync(() => {
    stopped = true;
    return true;
  });
  const ready = await Effect.runPromise(
    serviceProbe(restored, access, () => stopped)
  );
  assert.equal(ready, false);
  assert.equal(asked, 0);
  assert.equal(
    await Effect.runPromise(serviceProbe(Effect.succeed(true), access)),
    true
  );
  assert.equal(asked, 1);
});
