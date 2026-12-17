import assert from "node:assert/strict";

import { Effect, Semaphore } from "effect";

import { makeGrantCoordinator } from "../src/grants/executor.ts";
import type { GrantIntegration } from "../src/grants/executor.ts";
import { evaluateGrantPolicy } from "../src/grants/policy.ts";
import type { GrantForecast } from "../src/grants/policy.ts";
import {
  findActiveGrantAttempt,
  migrateGrantStore,
} from "../src/grants/store.ts";

const sample: GrantForecast = {
  now: 0,
  horizonEndsAt: 30_000,
  windows: [
    {
      id: "quota",
      capacity: 100,
      remaining: 1,
      nextResetAt: 10_000,
      periodMs: 10_000,
    },
  ],
  grants: [
    {
      accountId: "slot",
      grantId: "offer",
      provider: "alpha",
      offerKind: "banked",
      eligibleAt: [0],
      expiresAt: 5000,
      redemptionLatencyMs: 0,
      remainingGrantCount: 1,
      scope: { models: ["base"], windows: ["quota"] },
      semanticsVerified: true,
      unattendedPermission: "allowed",
      effects: [{ windowId: "quota", units: 100, reset: "refill" }],
    },
  ],
  demand: [{ at: 1000, units: { quota: 10 } }],
};

export const verifyRecovery = Effect.gen(function* crashAndRecover() {
  yield* migrateGrantStore;
  const decision = evaluateGrantPolicy(sample);
  assert.equal(decision.kind, "redeem");
  const lock = yield* Semaphore.make(1);
  const worker = () =>
    makeGrantCoordinator({
      now: () => 0,
      fence: (_, job) => lock.withPermit(job),
    });
  let calls = 0;
  const integration: GrantIntegration = {
    inspect: () => Effect.succeed(sample),
    redeem: () =>
      Effect.sync(() => {
        calls += 1;
        throw new Error("Simulated stop after provider acceptance");
      }),
    reconcile: (attempt) =>
      Effect.succeed({ observedAt: 1, ...attempt.expected }),
  };
  const stopped = yield* Effect.exit(worker().execute(decision, integration));
  assert.equal(stopped._tag, "Failure");
  assert.equal(calls, 1);
  const active = yield* findActiveGrantAttempt("alpha", "slot");
  assert.equal(active?.state, "started");
  const recovered = yield* worker().recover(integration);
  assert.equal(recovered[0]?.kind, "confirmed");
  assert.equal(
    (yield* worker().execute(decision, integration)).kind,
    "confirmed"
  );
  assert.equal(calls, 1);
});
