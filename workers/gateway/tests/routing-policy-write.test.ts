import assert from "node:assert/strict";

import { Deferred, Effect, Fiber, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { routerWithStore } from "../src/routing/router.ts";
import type { Principal } from "../src/routing/router.ts";
import { refusal } from "../src/routing/types.ts";
import { replayStore } from "./routing-shadow.ts";

const now = 100_000;
const scope = {
  organization: "org",
  workspace: "space",
  project: "project",
  product: "service",
  group: "group",
  expiresAt: now + 100,
};
const route: Route = {
  provider: "lab",
  model: "v1",
  account: "one",
  aliases: [],
  restriction: scope,
  connected: true,
  healthy: true,
  observedAt: now,
  maxStreams: 2,
  billing: "quota",
  windows: [],
};
const admin: Principal = {
  caller: "operator",
  credential: "session",
  team: "team",
  admin: true,
  maxConcurrent: 2,
  expiresAt: now + 200,
  entitlements: [{ ...scope, provider: route.provider }],
};
// An authorized no-op should still check the session before returning the revision.
const change = {
  provider: route.provider,
  model: route.model,
  enabled: true,
  revision: 1,
};
const environment = Layer.merge(
  TestClock.layer(),
  sqlLayer().pipe(Layer.provide(testLayer()))
);

const fixture = (inventory: Effect.Effect<readonly Route[]>, wait = 0) => {
  const options = {
    key: Redacted.make("synthetic"),
    pool: "test",
    generation: 1,
    check: Effect.void,
    maxWaitMs: 1000,
    maxQueue: 2,
    pinMs: 300_000,
    maxAgeMs: 60_000,
    inventory,
  };
  const db = replayStore(options);
  let updates = 0;
  const router = routerWithStore(options, {
    ...db,
    update: (work, recovering) =>
      Effect.gen(function* enter() {
        updates += 1;
        yield* TestClock.adjust(wait);
        return yield* db.update(work, recovering);
      }),
  });
  return { router, current: db.current, updates: () => updates };
};

test("a revocation during inventory blocks the change before the transaction", async () => {
  await Effect.runPromise(
    Effect.gen(function* delayed() {
      yield* TestClock.setTime(now);
      const started = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      const events: string[] = [];
      const { router, current, updates } = fixture(
        Effect.gen(function* inventory() {
          events.push("read");
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          events.push("ready");
          return [route];
        })
      );
      const before = yield* current;
      let revoked = false;
      const verify = Effect.suspend(() => {
        events.push("verify");
        return revoked ? Effect.fail(refusal("denied")) : Effect.succeed(admin);
      });
      const task = yield* Effect.forkChild(
        Effect.flip(router.setEnabled(verify, change))
      );
      yield* Deferred.await(started);
      assert.deepEqual(events, ["verify", "read"]);
      revoked = true;
      yield* Deferred.succeed(release, undefined);
      assert.equal((yield* Fiber.join(task)).reason, "denied");
      assert.deepEqual(events, ["verify", "read", "ready", "verify"]);
      assert.equal(updates(), 0);
      assert.deepEqual(yield* current, before);
    }).pipe(Effect.provide(environment))
  );
});

test("a different principal or failed refresh cannot enter a policy update", async () => {
  await Effect.runPromise(
    Effect.gen(function* changed() {
      yield* TestClock.setTime(now);
      let reads = 0;
      const { router, updates } = fixture(
        Effect.sync(() => {
          reads += 1;
          return [route];
        })
      );
      const demoted = { ...admin, admin: false };
      assert.equal(
        (yield* Effect.flip(router.setEnabled(Effect.succeed(demoted), change)))
          .reason,
        "forbidden"
      );
      assert.equal(reads, 0);
      const refresh = (second: Effect.Effect<Principal, unknown>) => {
        let calls = 0;
        return Effect.suspend(() => {
          calls += 1;
          return calls === 1 ? Effect.succeed(admin) : second;
        });
      };
      for (const difference of [
        demoted,
        { caller: "other" },
        { credential: "other" },
        { team: "other" },
        { maxConcurrent: 1 },
        { expiresAt: now + 300 },
        { entitlements: [] },
        {
          entitlements: [
            { ...scope, provider: route.provider, expiresAt: now + 101 },
          ],
        },
      ]) {
        const verify = refresh(Effect.succeed({ ...admin, ...difference }));
        assert.equal(
          (yield* Effect.flip(router.setEnabled(verify, change))).reason,
          "forbidden"
        );
      }
      for (const reason of [
        "denied",
        "forbidden",
        "rate_limited",
        "unavailable",
      ] as const) {
        const verify = refresh(Effect.fail(refusal(reason)));
        assert.equal(
          (yield* Effect.flip(router.setEnabled(verify, change))).reason,
          reason
        );
      }
      const outage = refresh(Effect.fail({ _tag: "Offline" }));
      assert.equal(
        (yield* Effect.flip(router.setEnabled(outage, change))).reason,
        "unavailable"
      );
      assert.equal(updates(), 0);
    }).pipe(Effect.provide(environment))
  );
});

test("the transaction checks expiry after waiting even with identical verification results", async () => {
  await Effect.runPromise(
    Effect.gen(function* expiry() {
      for (const wait of [99, 100, 200]) {
        yield* TestClock.setTime(now);
        let calls = 0;
        const { router, updates } = fixture(Effect.succeed([route]), wait);
        const verify = Effect.sync(() => {
          assert.equal(updates(), 0);
          calls += 1;
          return structuredClone(admin);
        });
        const result = router.setEnabled(verify, change);
        if (wait < 100) {
          assert.equal(yield* result, change.revision);
        } else {
          assert.equal(
            (yield* Effect.flip(result)).reason,
            wait === 100 ? "model_unavailable" : "forbidden"
          );
        }
        assert.equal(calls, 2);
        assert.equal(updates(), 1);
      }
    }).pipe(Effect.provide(environment))
  );
});
