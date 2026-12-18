// Synthetic grant inventory and provider actions exercise policy, persistence and recovery without
// connecting to any provider account.
import assert from "node:assert/strict";

import { Cause, Effect, Layer, Semaphore } from "effect";
import type { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import {
  classifyGrantReconciliation,
  makeGrantCoordinator,
} from "../src/grants/executor.ts";
import type {
  GrantFence,
  GrantIntegration,
  RedemptionResult,
} from "../src/grants/executor.ts";
import {
  evaluateGrantPolicy,
  grantSnapshots,
  simulateGrant,
} from "../src/grants/policy.ts";
import type {
  BankedGrant,
  GrantForecast,
  GrantProviderObservation,
} from "../src/grants/policy.ts";
import {
  findActiveGrantAttempt,
  listGrantAttemptsForRecovery,
  migrateGrantStore,
  prepareGrantAttempt,
  transitionGrantAttempt,
} from "../src/grants/store.ts";
import type { GrantDecisionAudit } from "../src/grants/store.ts";

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const sevenDays = 7 * day;

const bankedGrant = (overrides: Partial<BankedGrant> = {}): BankedGrant => ({
  accountId: "synthetic-account",
  eligibleAt: [0],
  effects: [
    {
      periodMs: sevenDays,
      reset: "refill",
      units: 100,
      windowId: "weekly:fable",
    },
  ],
  expiresAt: 3 * day,
  grantId: "synthetic-grant",
  offerKind: "banked",
  provider: "synthetic-provider",
  redemptionLatencyMs: 0,
  remainingGrantCount: 1,
  scope: { models: ["fable"], windows: ["weekly:fable"] },
  semanticsVerified: true,
  unattendedPermission: "allowed",
  ...overrides,
});

const forecast = (
  grants: readonly BankedGrant[],
  overrides: Partial<GrantForecast> = {}
): GrantForecast => ({
  demand: [
    { at: day, units: { "weekly:fable": 30 } },
    { at: 2 * day, units: { "weekly:fable": 50 } },
  ],
  grants,
  horizonEndsAt: 14 * day,
  now: 0,
  windows: [
    {
      capacity: 100,
      id: "weekly:fable",
      nextResetAt: sevenDays,
      periodMs: sevenDays,
      remaining: 40,
    },
  ],
  ...overrides,
});

const activeFence = (keys: string[]) => {
  const semaphores = new Map<string, Semaphore.Semaphore>();
  const fence: GrantFence = (key, effect) => {
    keys.push(key);
    let semaphore = semaphores.get(key);
    if (semaphore === undefined) {
      semaphore = Semaphore.makeUnsafe(1);
      semaphores.set(key, semaphore);
    }
    return semaphore.withPermit(effect);
  };
  return fence;
};

const withGrantStore = async <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>
) => {
  const database = databaseInMemory();
  const client = Layer.merge(sqlClient({}), database.layer).pipe(
    Layer.provideMerge(testLayer({ name: "watch" }))
  );
  const store = Layer.effectDiscard(migrateGrantStore).pipe(
    Layer.provideMerge(client)
  );
  return await Effect.runPromise(Effect.result(Effect.provide(effect, store)));
};

const syntheticProvider = (
  initialForecast: GrantForecast,
  options: {
    readonly result?: RedemptionResult;
    readonly unknownAfterCall?: boolean;
  } = {}
) => {
  const [grant] = initialForecast.grants;
  if (grant === undefined) {
    throw new Error("Synthetic case needs a grant");
  }
  let snapshot = grantSnapshots(initialForecast, grant, initialForecast.now);
  let observed: GrantProviderObservation = {
    observedAt: initialForecast.now,
    remainingGrantCount: snapshot.before.remainingGrantCount,
    windows: snapshot.before.windows.map((window) => ({ ...window })),
  };
  let currentForecast = initialForecast;
  let calls = 0;
  const result = options.result ?? "accepted";
  const integration: GrantIntegration = {
    inspect: () => Effect.sync(() => currentForecast),
    redeem: (candidate) =>
      Effect.sync(() => {
        calls += 1;
        snapshot = grantSnapshots(
          currentForecast,
          candidate,
          currentForecast.now
        );
        if (result === "accepted" && options.unknownAfterCall !== true) {
          observed = {
            observedAt: currentForecast.now,
            remainingGrantCount: snapshot.expected.remainingGrantCount,
            windows: snapshot.expected.windows.map((window) => ({ ...window })),
          };
        } else if (options.unknownAfterCall === true) {
          observed = {
            observedAt: null,
            remainingGrantCount: null,
            windows: [],
          };
        } else {
          observed = {
            observedAt: currentForecast.now,
            remainingGrantCount: snapshot.before.remainingGrantCount,
            windows: snapshot.before.windows.map((window) => ({ ...window })),
          };
        }
        return result;
      }),
    reconcile: () => Effect.sync(() => observed),
  };
  return {
    get calls() {
      return calls;
    },
    get observed() {
      return observed;
    },
    integration,
    observeExpected() {
      observed = {
        observedAt: currentForecast.now,
        remainingGrantCount: snapshot.expected.remainingGrantCount,
        windows: snapshot.expected.windows.map((window) => ({ ...window })),
      };
    },
    setForecast(next: GrantForecast) {
      currentForecast = next;
    },
  };
};

const decisionAudit = (id: string, accountId: string, grantId: string) =>
  ({
    accountId,
    blockedDemandAfter: 0,
    blockedDemandBefore: 1,
    decision: "redeem",
    decisionId: id,
    expectedBlockedEvents: 0,
    grantId,
    provider: "synthetic-provider",
    reason: "capacity_gap",
    recordedAt: 0,
    redeemAt: 0,
  }) satisfies GrantDecisionAudit;

test("simulates a model-scoped weekly return without refilling another model or a shared session", () => {
  const fable = bankedGrant({
    effects: [
      {
        periodMs: sevenDays,
        reset: "refill",
        units: 100,
        windowId: "weekly:fable",
      },
    ],
    scope: { models: ["fable"], windows: ["weekly:fable"] },
  });
  const scenario = forecast([fable], {
    demand: [
      { at: day, units: { "weekly:fable": 30 } },
      { at: 2 * day, units: { "weekly:other": 20 } },
      { at: 2 * day, units: { "session:shared": 10 } },
    ],
    windows: [
      {
        capacity: 100,
        id: "weekly:fable",
        nextResetAt: sevenDays,
        periodMs: sevenDays,
        remaining: 0,
      },
      {
        capacity: 100,
        id: "weekly:other",
        nextResetAt: sevenDays,
        periodMs: sevenDays,
        remaining: 0,
      },
      {
        capacity: 100,
        id: "session:shared",
        nextResetAt: 5 * hour,
        periodMs: 5 * hour,
        remaining: 0,
      },
    ],
  });
  const result = simulateGrant(scenario, fable, 0);
  assert.deepEqual(result.blockedTurns, [1]);
});

test("a concurrent session reset replenishes the session bucket and leaves weekly quota unchanged", () => {
  const result = simulateGrant(
    forecast([], {
      demand: [
        { at: hour, units: { "session:shared": 10 } },
        { at: 6 * hour, units: { "session:shared": 10 } },
        { at: 6 * hour, units: { "weekly:fable": 10 } },
      ],
      windows: [
        {
          capacity: 100,
          id: "weekly:fable",
          nextResetAt: sevenDays,
          periodMs: sevenDays,
          remaining: 0,
        },
        {
          capacity: 100,
          id: "session:shared",
          nextResetAt: 5 * hour,
          periodMs: 5 * hour,
          remaining: 0,
        },
      ],
    })
  );
  assert.deepEqual(result.blockedTurns, [0, 2]);
});

test("simulates a one millisecond reset cadence with bounded arithmetic", () => {
  const farFuture = 1_000_000_000;
  const result = simulateGrant(
    forecast([], {
      demand: [{ at: farFuture, units: { fast: 1 } }],
      horizonEndsAt: farFuture,
      windows: [
        {
          capacity: 10,
          id: "fast",
          nextResetAt: 1,
          periodMs: 1,
          remaining: 0,
        },
      ],
    })
  );
  assert.deepEqual(result.blockedTurns, []);
});

test("rejects a period restart that moves the weekly refill past a later capacity gap", () => {
  const restart = bankedGrant({
    eligibleAt: [2 * day],
    effects: [
      {
        periodMs: sevenDays,
        reset: "restart",
        units: 100,
        windowId: "weekly:fable",
      },
    ],
  });
  const scenario = forecast([restart], {
    demand: [
      { at: 2 * day, units: { "weekly:fable": 80 } },
      { at: 8 * day, units: { "weekly:fable": 50 } },
    ],
    horizonEndsAt: 17 * day,
    windows: [
      {
        capacity: 100,
        id: "weekly:fable",
        nextResetAt: sevenDays,
        periodMs: sevenDays,
        remaining: 0,
      },
    ],
  });
  assert.deepEqual(evaluateGrantPolicy(scenario), {
    blockedDemand: 80,
    kind: "hold",
    reason: "grant_does_not_help",
  });
});

test("keeps credits, promotions, unverified effects and unknown unattended permission observation-only", () => {
  for (const grant of [
    bankedGrant({ offerKind: "usage_credit" }),
    bankedGrant({ offerKind: "promotion" }),
    bankedGrant({ semanticsVerified: false }),
    bankedGrant({ unattendedPermission: "unknown" }),
  ]) {
    const decision = evaluateGrantPolicy(forecast([grant]));
    assert.equal(decision.kind, "hold");
  }
});

test("waits until the selected redemption time, then redeems once and verifies all provider state", async () => {
  const keys: string[] = [];
  let currentTime = day;
  const selected = bankedGrant({ eligibleAt: [0, 2 * day] });
  const initial = forecast([selected]);
  const planned = evaluateGrantPolicy(initial);
  assert.equal(planned.kind, "redeem");
  if (planned.kind !== "redeem") {
    throw new Error("Expected a planned grant");
  }
  assert.equal(planned.redeemAt, 2 * day);

  const provider = syntheticProvider(initial);
  const coordinator = makeGrantCoordinator({
    fence: activeFence(keys),
    newId: (() => {
      let id = 0;
      return () => {
        id += 1;
        return `attempt-${id}`;
      };
    })(),
    now: () => currentTime,
  });

  const result = await withGrantStore(
    Effect.gen(function* executeWithWait() {
      const before = yield* coordinator.execute(planned, provider.integration);
      currentTime = 2 * day;
      provider.setForecast(
        forecast([selected], {
          demand: [{ at: currentTime, units: { "weekly:fable": 50 } }],
          now: currentTime,
          windows: [
            {
              capacity: 100,
              id: "weekly:fable",
              nextResetAt: sevenDays,
              periodMs: sevenDays,
              remaining: 10,
            },
          ],
        })
      );
      const after = yield* coordinator.execute(planned, provider.integration);
      const repeated = yield* coordinator.execute(
        planned,
        provider.integration
      );
      return { after, before, repeated };
    })
  );
  assert.equal(result._tag, "Success");
  if (result._tag !== "Success") {
    return;
  }
  assert.equal(result.success.before.kind, "wait");
  assert.equal(result.success.after.kind, "confirmed");
  assert.equal(result.success.repeated.kind, "confirmed");
  assert.equal(provider.calls, 1);
  assert.equal(keys.length, 3);
  assert.ok(keys.every((key) => key === keys[0]));
});

test("rejects a colliding account and grant id from another provider", async () => {
  const grant = bankedGrant();
  const initial = forecast([grant]);
  const decision = evaluateGrantPolicy(initial);
  assert.equal(decision.kind, "redeem");
  if (decision.kind !== "redeem") {
    throw new Error("Expected a planned grant");
  }
  const synthetic = syntheticProvider(initial);
  const collidingProvider: GrantIntegration = {
    ...synthetic.integration,
    inspect: () =>
      Effect.succeed(forecast([bankedGrant({ provider: "another-provider" })])),
  };
  const coordinator = makeGrantCoordinator({
    fence: activeFence([]),
    newId: () => "colliding-attempt",
    now: () => 0,
  });

  const result = await withGrantStore(
    Effect.gen(function* checkProvider() {
      const execution = yield* coordinator.execute(decision, collidingProvider);
      const active = yield* findActiveGrantAttempt(
        "synthetic-provider",
        grant.accountId
      );
      return { active, execution };
    })
  );
  assert.equal(result._tag, "Success");
  if (result._tag !== "Success") {
    return;
  }
  assert.equal(result.success.execution.kind, "stale");
  assert.equal(result.success.active, undefined);
  assert.equal(synthetic.calls, 0);
});

test("clears a prepared attempt when permission changes before the external call", async () => {
  const initialGrant = bankedGrant();
  const initial = forecast([initialGrant]);
  const decision = evaluateGrantPolicy(initial);
  assert.equal(decision.kind, "redeem");
  if (decision.kind !== "redeem") {
    throw new Error("Expected a planned grant");
  }
  const synthetic = syntheticProvider(initial);
  let inspections = 0;
  const changedPermission: GrantIntegration = {
    ...synthetic.integration,
    inspect: () => {
      inspections += 1;
      const current =
        inspections === 1
          ? initial
          : forecast([bankedGrant({ unattendedPermission: "unknown" })]);
      return Effect.succeed(current);
    },
  };
  const coordinator = makeGrantCoordinator({
    fence: activeFence([]),
    newId: () => "permission-changed",
    now: () => 0,
  });

  const result = await withGrantStore(
    Effect.gen(function* checkPermission() {
      const execution = yield* coordinator.execute(decision, changedPermission);
      const active = yield* findActiveGrantAttempt(
        "synthetic-provider",
        initialGrant.accountId
      );
      return { active, execution };
    })
  );
  assert.equal(result._tag, "Success");
  if (result._tag !== "Success") {
    return;
  }
  assert.equal(result.success.execution.kind, "stale");
  assert.equal(result.success.active, undefined);
  assert.equal(synthetic.calls, 0);
});

test("clears a prepared attempt when provider quota changes before the external call", async () => {
  const initialGrant = bankedGrant();
  const initial = forecast([initialGrant]);
  const decision = evaluateGrantPolicy(initial);
  assert.equal(decision.kind, "redeem");
  if (decision.kind !== "redeem") {
    throw new Error("Expected a planned grant");
  }
  const synthetic = syntheticProvider(initial);
  let inspections = 0;
  const changedBalance: GrantIntegration = {
    ...synthetic.integration,
    inspect: () => {
      inspections += 1;
      return Effect.succeed(
        inspections === 1
          ? initial
          : forecast([initialGrant], {
              windows: [
                {
                  capacity: 100,
                  id: "weekly:fable",
                  nextResetAt: sevenDays,
                  periodMs: sevenDays,
                  remaining: 45,
                },
              ],
            })
      );
    },
  };
  const coordinator = makeGrantCoordinator({
    fence: activeFence([]),
    newId: () => "balance-changed",
    now: () => 0,
  });

  const result = await withGrantStore(
    Effect.gen(function* checkBalance() {
      const execution = yield* coordinator.execute(decision, changedBalance);
      const active = yield* findActiveGrantAttempt(
        "synthetic-provider",
        initialGrant.accountId
      );
      return { active, execution };
    })
  );
  assert.equal(result._tag, "Success");
  if (result._tag !== "Success") {
    return;
  }
  assert.equal(result.success.execution.kind, "stale");
  assert.equal(result.success.active, undefined);
  assert.equal(synthetic.calls, 0);
});

test("quarantines uncertain provider state durably and reconciles it without retrying redemption", async () => {
  const keys: string[] = [];
  const fable = bankedGrant();
  const scenario = forecast([fable]);
  const decision = evaluateGrantPolicy(scenario);
  assert.equal(decision.kind, "redeem");
  if (decision.kind !== "redeem") {
    throw new Error("Expected a planned grant");
  }
  const provider = syntheticProvider(scenario, {
    result: "unknown",
    unknownAfterCall: true,
  });
  const coordinator = makeGrantCoordinator({
    fence: activeFence(keys),
    newId: () => "attempt-uncertain",
    now: () => 0,
  });

  const otherGrant = bankedGrant({ grantId: "synthetic-grant-two" });
  const otherDecision = evaluateGrantPolicy(forecast([otherGrant]));
  assert.equal(otherDecision.kind, "redeem");
  if (otherDecision.kind !== "redeem") {
    throw new Error("Expected a second candidate");
  }
  const result = await withGrantStore(
    Effect.gen(function* recoverAfterUncertain() {
      const first = yield* coordinator.execute(decision, provider.integration);
      const blocked = yield* coordinator.execute(
        otherDecision,
        provider.integration
      );
      provider.observeExpected();
      const recovered = yield* coordinator.recover(provider.integration);
      return { blocked, first, recovered };
    })
  );
  assert.equal(result._tag, "Success");
  if (result._tag !== "Success") {
    return;
  }
  assert.equal(result.success.first.kind, "quarantined");
  assert.equal(result.success.blocked.kind, "quarantined");
  assert.equal(result.success.recovered[0]?.kind, "confirmed");
  assert.equal(provider.calls, 1);
});

test("invalid attempt times cannot create or advance a grant", async () => {
  const input = {
    accountId: "slot",
    attemptId: "clock",
    audit: decisionAudit("decision", "slot", "offer"),
    before: { remainingGrantCount: 1, windows: [] },
    createdAt: 0,
    expected: { remainingGrantCount: 0, windows: [] },
    grantId: "offer",
    provider: "synthetic-provider",
  };
  const result = await withGrantStore(
    Effect.gen(function* invalidAttemptTimes() {
      const start = yield* Effect.exit(
        prepareGrantAttempt({
          ...input,
          createdAt: Number.MAX_SAFE_INTEGER + 1,
        })
      );
      const original = yield* prepareGrantAttempt(input);
      assert.equal(original.created, true);
      const advance = yield* Effect.exit(
        transitionGrantAttempt("clock", ["prepared"], "started", 1.5)
      );
      for (const exit of [start, advance]) {
        assert.equal(exit._tag, "Failure");
        const error = Cause.squash(exit.cause);
        assert.ok(error instanceof RangeError);
        assert.equal(error.message, "Invalid grant attempt timestamp");
      }
      assert.deepEqual(
        yield* findActiveGrantAttempt(input.provider, input.accountId),
        original.attempt
      );
    })
  );
  assert.equal(result._tag, "Success");
});

test("the database allows one in-flight grant per provider account across different offers", async () => {
  const before = { remainingGrantCount: 2, windows: [] } as const;
  const expected = { remainingGrantCount: 1, windows: [] } as const;
  const makeInput = (grantId: string, attemptId: string, auditId: string) => ({
    accountId: "same-account",
    attemptId,
    audit: decisionAudit(auditId, "same-account", grantId),
    before,
    createdAt: 0,
    expected,
    grantId,
    provider: "synthetic-provider",
  });

  const result = await withGrantStore(
    Effect.gen(function* conflictingStarts() {
      const attempts = yield* Effect.all(
        [
          prepareGrantAttempt(makeInput("offer-a", "attempt-a", "audit-a")),
          prepareGrantAttempt(makeInput("offer-b", "attempt-b", "audit-b")),
        ],
        { concurrency: "unbounded" }
      );
      const active = yield* findActiveGrantAttempt(
        "synthetic-provider",
        "same-account"
      );
      const pending = yield* listGrantAttemptsForRecovery;
      return { active, attempts, pending };
    })
  );
  assert.equal(result._tag, "Success");
  if (result._tag !== "Success") {
    return;
  }
  assert.equal(
    result.success.attempts.filter(({ created }) => created).length,
    1
  );
  assert.ok(result.success.active);
  assert.equal(result.success.pending.length, 0);
});

test("reconciliation checks the grant count, exact affected balances and refill timestamps", () => {
  const scenario = forecast([bankedGrant()]);
  const [grant] = scenario.grants;
  assert.ok(grant);
  const snapshots = grantSnapshots(scenario, grant, 0);
  const attempt = {
    accountId: grant.accountId,
    attemptId: "synthetic-attempt",
    before: snapshots.before,
    createdAt: 0,
    expected: snapshots.expected,
    grantId: grant.grantId,
    provider: grant.provider,
    quarantineReason: null,
    state: "started",
    updatedAt: 0,
  } satisfies Parameters<typeof classifyGrantReconciliation>[0];
  assert.equal(
    classifyGrantReconciliation(attempt, {
      observedAt: attempt.updatedAt,
      remainingGrantCount: snapshots.expected.remainingGrantCount,
      windows: snapshots.expected.windows,
    }),
    "applied"
  );
  const delayed = { ...snapshots.before, observedAt: attempt.updatedAt + 1 };
  assert.equal(classifyGrantReconciliation(attempt, delayed), "unknown");
  assert.equal(
    classifyGrantReconciliation(attempt, {
      ...delayed,
      rejectedAttemptId: "other-attempt",
    }),
    "unknown"
  );
  assert.equal(
    classifyGrantReconciliation(attempt, {
      ...delayed,
      rejectedAttemptId: attempt.attemptId,
    }),
    "not_applied"
  );
  assert.equal(
    classifyGrantReconciliation(attempt, {
      observedAt: attempt.updatedAt,
      remainingGrantCount: snapshots.expected.remainingGrantCount,
      windows: snapshots.before.windows,
    }),
    "unknown"
  );
});
