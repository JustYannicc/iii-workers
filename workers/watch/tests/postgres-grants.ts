import assert from "node:assert/strict";

import { Cause, Effect, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { makeGrantCoordinator } from "../src/grants/executor.ts";
import type { GrantIntegration } from "../src/grants/executor.ts";
import { evaluateGrantPolicy } from "../src/grants/policy.ts";
import type { GrantForecast } from "../src/grants/policy.ts";
import {
  findActiveGrantAttempt,
  findGrantAttempt,
  listGrantAttemptsForRecovery,
  migrateGrantStore,
  prepareGrantAttempt,
  transitionGrantAttempt,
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

const verifyTimes = Effect.gen(function* checkAttemptTimes() {
  const sql = yield* SqlClient.SqlClient;
  const identity = { provider: "alpha", accountId: "clock", grantId: "offer" };
  const input = {
    ...identity,
    attemptId: "times",
    createdAt: Number.MIN_SAFE_INTEGER,
    before: { remainingGrantCount: 1, windows: [] },
    expected: { remainingGrantCount: 0, windows: [] },
    audit: {
      ...identity,
      decisionId: "initial",
      decision: "redeem",
      reason: "capacity_gap",
      recordedAt: 0,
      redeemAt: 0,
      blockedDemandBefore: 1,
      blockedDemandAfter: 0,
      expectedBlockedEvents: 0,
    },
  } as const;
  const first = yield* prepareGrantAttempt(input);
  assert.equal(first.created, true);
  assert.equal(first.attempt.createdAt, Number.MIN_SAFE_INTEGER);
  assert.equal(first.attempt.updatedAt, Number.MIN_SAFE_INTEGER);
  assert.ok(
    yield* transitionGrantAttempt(
      "times",
      ["prepared"],
      "uncertain",
      Number.MAX_SAFE_INTEGER
    )
  );
  const [recovery] = yield* listGrantAttemptsForRecovery;
  const existing = yield* prepareGrantAttempt(input);
  assert.equal(existing.created, false);
  for (const attempt of [
    recovery,
    existing.attempt,
    yield* findGrantAttempt("alpha", "clock", "offer"),
    yield* findActiveGrantAttempt("alpha", "clock"),
  ]) {
    assert.equal(attempt?.createdAt, Number.MIN_SAFE_INTEGER);
    assert.equal(attempt?.updatedAt, Number.MAX_SAFE_INTEGER);
  }

  // An invalid existing row must also roll back the new decision on conflict.
  const conflict = prepareGrantAttempt({
    ...input,
    attemptId: "other",
    audit: { ...input.audit, decisionId: "conflict" },
  });
  for (const [created, updated] of [
    [-9_007_199_254_740_992n, 0n],
    [0n, 9_007_199_254_740_992n],
  ] as const) {
    yield* sql`UPDATE watch_grant_attempts SET created_at = ${created}, updated_at = ${updated}
      WHERE attempt_id = 'times'`;
    for (const result of [
      yield* Effect.exit(listGrantAttemptsForRecovery),
      yield* Effect.exit(conflict),
    ]) {
      assert.equal(result._tag, "Failure");
      const error = Cause.squash(result.cause);
      assert.ok(error instanceof RangeError);
      assert.equal(error.message, "Invalid grant attempt timestamp");
    }
    assert.deepEqual(
      yield* sql`SELECT decision_id FROM watch_grant_decisions WHERE decision_id = 'conflict'`,
      []
    );
  }
  yield* sql`DELETE FROM watch_grant_attempts WHERE attempt_id = 'times'`;
});

export const verifyRecovery = Effect.gen(function* crashAndRecover() {
  yield* migrateGrantStore;
  yield* verifyTimes;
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
