// The whole execution, with a synthetic provider: a redemption never reaches the provider while
// a request is live on its account.
import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { afterAll, test } from "vitest";

import { makeGrantCoordinator } from "../src/grants/executor.ts";
import type { GrantIntegration } from "../src/grants/lifecycle.ts";
import { evaluateGrantPolicy, grantSnapshots } from "../src/grants/policy.ts";
import type { GrantForecast } from "../src/grants/policy.ts";
import { arrangeRouting, onCopy } from "./support/grant-routing.ts";
import type { Routing } from "./support/grant-routing.ts";
import { startPostgres } from "./support/pglite.ts";

const template = await startPostgres();
afterAll(async () => {
  await template.close();
});

const scenario: GrantForecast = {
  demand: [{ at: 1000, units: { quota: 10 } }],
  grants: [
    {
      accountId: "slot-a",
      effects: [{ reset: "refill", units: 100, windowId: "quota" }],
      eligibleAt: [0],
      expiresAt: 5000,
      grantId: "offer",
      offerKind: "banked",
      provider: "synthetic-provider",
      redemptionLatencyMs: 0,
      remainingGrantCount: 1,
      scope: { models: ["base"], windows: ["quota"] },
      semanticsVerified: true,
      unattendedPermission: "allowed",
    },
  ],
  horizonEndsAt: 30_000,
  now: 0,
  windows: [
    {
      capacity: 100,
      id: "quota",
      nextResetAt: 10_000,
      periodMs: 10_000,
      remaining: 1,
    },
  ],
};

const provider = () => {
  const [grant] = scenario.grants;
  assert.ok(grant);
  const { expected } = grantSnapshots(scenario, grant, 0);
  const sent: string[] = [];
  const integration: GrantIntegration = {
    inspect: () => Effect.succeed(scenario),
    reconcile: () => Effect.succeed({ observedAt: 1, ...expected }),
    redeem: (_grant, attemptId) =>
      Effect.sync(() => {
        sent.push(attemptId);
        return "accepted" as const;
      }),
  };
  return { integration, sent };
};

const coordinator = (
  routing: Routing,
  drainMs: number,
  onCount: Effect.Effect<void>
) =>
  makeGrantCoordinator({
    drain: {
      ...routing.drain,
      drainMs,
      liveHolds: (lease, slot) =>
        routing.drain.liveHolds(lease, slot).pipe(Effect.tap(() => onCount)),
    },
    fence: (_key, effect) => effect,
    lease: routing.lease(),
    newId: () => crypto.randomUUID(),
    now: () => 0,
  });

const decision = evaluateGrantPolicy(scenario);

test("no redemption is sent while a request is live on the account", async () => {
  await onCopy(
    template,
    Effect.gen(function* liveHold() {
      const routing = yield* arrangeRouting();
      assert.equal(yield* routing.admit("slot-a"), "admitted");
      const { integration, sent } = provider();
      const counted = yield* Deferred.make<undefined>();
      const run = coordinator(
        routing,
        90_000,
        Effect.suspend(() =>
          routing.counted() === 3
            ? Deferred.succeed(counted, undefined)
            : Effect.void
        )
      );
      const fiber = yield* Effect.forkChild(run.execute(decision, integration));
      yield* Deferred.await(counted);
      assert.deepEqual(sent, []);
      yield* routing.settle("slot-a");
      const result = yield* Fiber.join(fiber);
      assert.equal(result.kind, "confirmed");
      assert.equal(sent.length, 1);
    })
  );
});

test("a request that outlasts the drain bound abandons the redemption, and nothing is sent", async () => {
  await onCopy(
    template,
    Effect.gen(function* outlasts() {
      const routing = yield* arrangeRouting();
      assert.equal(yield* routing.admit("slot-a"), "admitted");
      const { integration, sent } = provider();
      const result = yield* coordinator(routing, 1, Effect.void).execute(
        decision,
        integration
      );
      assert.equal(result.kind, "abandoned");
      assert.deepEqual(sent, []);
      // The live request was never disturbed, and new ones may come again.
      assert.equal(yield* routing.admit("slot-a"), "admitted");
    })
  );
});
