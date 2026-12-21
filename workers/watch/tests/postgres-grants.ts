// Grant coordination on a real, disposable PostgreSQL: what one PGlite session cannot show.
// Lock order under contention between an admission and a drain, both ways, and two
// coordinators racing for one account on separate connections. Synthetic accounts only.
import assert from "node:assert/strict";

import { Cause, Deferred, Effect, Fiber, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { check } from "iii-effect-adapters/generation";

import { beginGrantDrain, stepGrantDrain } from "../src/grants/drain.ts";
import type { GrantDrain } from "../src/grants/drain.ts";
import { watchExclusions } from "../src/grants/exclusions.ts";
import { makeGrantCoordinator } from "../src/grants/executor.ts";
import type { GrantIntegration } from "../src/grants/lifecycle.ts";
import { evaluateGrantPolicy, grantSnapshots } from "../src/grants/policy.ts";
import type { GrantForecast } from "../src/grants/policy.ts";
import {
  findActiveGrantAttempt,
  findGrantAttempt,
} from "../src/grants/store.ts";
import {
  moveGrantAttempt,
  startGrantAttempt,
} from "../src/grants/transitions.ts";
import {
  account,
  arrangeRouting,
  drainInput,
} from "./support/grant-routing.ts";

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
      accountId: account,
      grantId: "offer",
      provider: "synthetic-provider",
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

const invalidTime = (exit: {
  readonly _tag: string;
  readonly cause?: Cause.Cause<unknown>;
}) => {
  assert.equal(exit._tag, "Failure");
  assert.ok(exit.cause);
  const error = Cause.squash(exit.cause);
  assert.ok(error instanceof RangeError);
  assert.equal(error.message, "Invalid grant attempt timestamp");
};

// BIGINT times survive the driver exactly, and an invalid stored time rolls back a conflicting
// drain, its decision audit included.
const verifyTimes = Effect.gen(function* checkAttemptTimes() {
  const sql = yield* SqlClient.SqlClient;
  const routing = yield* arrangeRouting();
  const lease = routing.lease();
  const input = {
    ...drainInput("times", "offer"),
    createdAt: Number.MIN_SAFE_INTEGER,
  };
  const first = yield* beginGrantDrain(lease, routing.drain, input);
  assert.equal(first.attempt.createdAt, Number.MIN_SAFE_INTEGER);
  const prepared = yield* stepGrantDrain(
    lease,
    routing.drain,
    first.attempt,
    0
  );
  const started = yield* startGrantAttempt(lease, prepared, 0);
  assert.ok(started);
  yield* moveGrantAttempt(lease, started, {
    at: Number.MAX_SAFE_INTEGER,
    from: ["started"],
    to: "uncertain",
  });
  const existing = yield* beginGrantDrain(lease, routing.drain, input);
  assert.equal(existing.created, false);
  for (const attempt of [
    existing.attempt,
    yield* findGrantAttempt(
      routing.pool,
      "synthetic-provider",
      account,
      "offer"
    ),
    yield* findActiveGrantAttempt(routing.pool, account),
  ]) {
    assert.equal(attempt?.createdAt, Number.MIN_SAFE_INTEGER);
    assert.equal(attempt?.updatedAt, Number.MAX_SAFE_INTEGER);
  }
  const conflict = beginGrantDrain(lease, routing.drain, {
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
    invalidTime(yield* Effect.exit(conflict));
    assert.deepEqual(
      yield* sql`SELECT decision_id FROM watch_grant_decisions WHERE decision_id = 'conflict'`,
      []
    );
  }
  yield* sql`DELETE FROM watch_grant_attempts WHERE pool = ${lease.pool}`;
});

// A stop after the provider accepted: the replacement never sends again and holds the account.
export const verifyRecovery = Effect.gen(function* crashAndRecover() {
  yield* verifyTimes;
  const decision = evaluateGrantPolicy(sample);
  assert.equal(decision.kind, "redeem");
  const routing = yield* arrangeRouting();
  const [grant] = sample.grants;
  assert.ok(grant);
  const { expected } = grantSnapshots(sample, grant, 0);
  let calls = 0;
  const integration: GrantIntegration = {
    inspect: () => Effect.succeed(sample),
    redeem: () =>
      Effect.sync(() => {
        calls += 1;
        throw new Error("Simulated stop after provider acceptance");
      }),
    reconcile: () => Effect.succeed({ observedAt: 1, ...expected }),
  };
  const worker = () =>
    makeGrantCoordinator({
      drain: routing.drain,
      fence: (_key, job) => job,
      lease: routing.lease(),
      now: () => 0,
    });
  const stopped = yield* Effect.exit(worker().execute(decision, integration));
  assert.equal(stopped._tag, "Failure");
  assert.equal(calls, 1);
  assert.equal(
    (yield* findActiveGrantAttempt(routing.pool, account))?.state,
    "started"
  );
  yield* routing.takeover();
  assert.deepEqual(yield* worker().recover(integration), []);
  assert.equal(
    (yield* findActiveGrantAttempt(routing.pool, account))?.state,
    "uncertain"
  );
  assert.equal(
    (yield* worker().execute(decision, integration)).kind,
    "uncertain"
  );
  assert.equal(calls, 1);
  assert.equal(yield* routing.admit(account), "capacity");
});

const lockWaiters = (needle: string) =>
  Effect.gen(function* waiting() {
    const sql = yield* SqlClient.SqlClient;
    for (let attempt = 0; attempt < 200_000; attempt += 1) {
      yield* sql`SELECT pg_stat_clear_snapshot()`;
      const [row] = yield* sql<{
        waiting: number;
      }>`SELECT count(*)::int AS waiting
        FROM pg_stat_activity WHERE datname = current_database()
        AND wait_event_type = 'Lock' AND query LIKE ${needle}`;
      if ((row?.waiting ?? 0) > 0) {
        return true;
      }
    }
    return false;
  });

/**
 * `connection` is a second, independent connection to the same database. Each case holds one
 * side's route-state lock and shows the other waits for it and then sees what it committed.
 */
export const verifyGrantRace = <E>(
  connection: Layer.Layer<SqlClient.SqlClient, E>
) =>
  Effect.gen(function* race() {
    const sql = yield* SqlClient.SqlClient;
    const elsewhere = yield* Layer.build(connection);

    // An admission holding the route lock: the drain waits, then counts the hold it committed.
    {
      const routing = yield* arrangeRouting();
      const lease = routing.lease();
      const locked = yield* Deferred.make<true>();
      const go = yield* Deferred.make<true>();
      const admission = yield* sql
        .withTransaction(
          Effect.gen(function* admitSlowly() {
            yield* check(lease);
            yield* sql`SELECT 1 FROM gateway_route_state WHERE pool = ${lease.pool} FOR UPDATE`;
            yield* Deferred.succeed(locked, true);
            yield* Deferred.await(go);
            assert.deepEqual(yield* watchExclusions(lease), []);
            yield* sql`INSERT INTO test_route_holds(pool, account) VALUES (${lease.pool}, ${account})`;
          })
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(locked);
      const drain = yield* beginGrantDrain(
        lease,
        routing.drain,
        drainInput("waits", "g1")
      ).pipe(Effect.provide(elsewhere), Effect.forkChild);
      assert.equal(
        yield* lockWaiters("%gateway_route_state%FOR UPDATE%"),
        true
      );
      yield* Deferred.succeed(go, true);
      yield* Fiber.join(admission);
      const { attempt } = yield* Fiber.join(drain);
      assert.equal(
        (yield* stepGrantDrain(lease, routing.drain, attempt, 1)).state,
        "draining"
      );
      yield* routing.settle(account);
      assert.equal(
        (yield* stepGrantDrain(lease, routing.drain, attempt, 2)).state,
        "prepared"
      );
    }

    // A drain holding the route lock: the admission waits, then sees the draining row.
    {
      const routing = yield* arrangeRouting();
      const lease = routing.lease();
      const locked = yield* Deferred.make<true>();
      const go = yield* Deferred.make<true>();
      const slow: GrantDrain = {
        ...routing.drain,
        liveHolds: (token, slot) =>
          routing.drain.liveHolds(token, slot).pipe(
            Effect.tap(() => Deferred.succeed(locked, true)),
            Effect.tap(() => Deferred.await(go))
          ),
      };
      const drain = yield* beginGrantDrain(
        lease,
        slow,
        drainInput("first", "g1")
      ).pipe(Effect.forkChild);
      yield* Deferred.await(locked);
      const admission = yield* routing
        .admit(account)
        .pipe(Effect.provide(elsewhere), Effect.forkChild);
      assert.equal(
        yield* lockWaiters("%gateway_route_state%FOR UPDATE%"),
        true
      );
      yield* Deferred.succeed(go, true);
      assert.equal((yield* Fiber.join(drain)).created, true);
      assert.equal(yield* Fiber.join(admission), "capacity");
    }

    // Two coordinators race for one account, again and again: one drains, the other answers
    // its row, and nothing deadlocks.
    for (let round = 0; round < 25; round += 1) {
      const routing = yield* arrangeRouting();
      const lease = routing.lease();
      const sameGrant = round % 2 === 0;
      const [left, right] = yield* Effect.all(
        [
          beginGrantDrain(lease, routing.drain, drainInput(`l${round}`, "g1")),
          beginGrantDrain(
            lease,
            routing.drain,
            drainInput(`r${round}`, sameGrant ? "g1" : "g2")
          ).pipe(Effect.provide(elsewhere)),
          routing.admit(account).pipe(Effect.provide(elsewhere)),
        ],
        { concurrency: "unbounded" }
      );
      assert.equal([left, right].filter(({ created }) => created).length, 1);
      assert.equal(left.attempt.attemptId, right.attempt.attemptId);
      const [rows] = yield* sql<{ n: number }>`SELECT count(*)::int AS n
        FROM watch_grant_attempts WHERE pool = ${lease.pool}`;
      assert.equal(rows?.n, 1);
    }
  }).pipe(Effect.scoped);
