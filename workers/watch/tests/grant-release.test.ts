// A drain only counts while routers read this store, one grant runs per account on any provider,
// and an attempt nobody is finishing does not keep its account out of routing. Synthetic data.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, test } from "vitest";

import {
  beginGrantDrain,
  stepGrantDrain,
  sweepGrantDrains,
} from "../src/grants/drain.ts";
import { makeGrantCoordinator } from "../src/grants/executor.ts";
import { GrantUnavailable } from "../src/grants/fence.ts";
import type { GrantIntegration } from "../src/grants/lifecycle.ts";
import { evaluateGrantPolicy } from "../src/grants/policy.ts";
import type { GrantForecast } from "../src/grants/policy.ts";
import { findActiveGrantAttempt } from "../src/grants/store.ts";
import {
  moveGrantAttempt,
  startGrantAttempt,
} from "../src/grants/transitions.ts";
import {
  account,
  arrangeRouting,
  drainInput,
  onCopy,
} from "./support/grant-routing.ts";
import { startPostgres } from "./support/pglite.ts";

const template = await startPostgres();
afterAll(async () => {
  await template.close();
});

const refusal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(
    Effect.map((failure) => {
      assert.ok(failure instanceof GrantUnavailable);
      return failure.reason;
    })
  );

const expire = Effect.gen(function* pastBound() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE watch_grant_attempts
    SET drain_deadline = pg_catalog.clock_timestamp() - interval '1 second'
    WHERE state = 'draining'`;
});

test("a drain refuses until a router of its generation has read this store's exclusions", async () => {
  await onCopy(
    template,
    Effect.gen(function* unread() {
      const routing = yield* arrangeRouting({ initialize: false });
      const begin = beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("a", "grant-1")
      );
      assert.equal(yield* refusal(begin), "routing");
      // The router read the feed while admitting a request on another account.
      assert.equal(yield* routing.admit("slot-b"), "admitted");
      assert.equal((yield* begin).created, true);
      // A new owner's drain refuses on the old owner's mark until its own router reads.
      const next = yield* routing.takeover(false);
      const after = beginGrantDrain(
        next,
        routing.drain,
        drainInput("b", "grant-2", "slot-b")
      );
      assert.equal(yield* refusal(after), "routing");
      assert.equal(yield* routing.admit(account), "capacity");
      assert.equal((yield* after).created, true);
    })
  );
});

test("an expired drain nobody steps is released by the next drain and by the sweep", async () => {
  await onCopy(
    template,
    Effect.gen(function* stuck() {
      const routing = yield* arrangeRouting();
      const lease = routing.lease();
      yield* beginGrantDrain(lease, routing.drain, drainInput("a", "grant-1"));
      yield* expire;
      const next = yield* beginGrantDrain(
        lease,
        routing.drain,
        drainInput("b", "grant-2")
      );
      assert.equal(next.created, true);
      yield* expire;
      assert.equal(yield* routing.admit(account), "capacity");
      yield* sweepGrantDrains(lease, 1);
      assert.equal(yield* routing.admit(account), "admitted");
    })
  );
});

test("a drain still within its bound is left alone by the sweep", async () => {
  await onCopy(
    template,
    Effect.gen(function* fresh() {
      const routing = yield* arrangeRouting();
      yield* beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("a", "grant-1")
      );
      yield* sweepGrantDrains(routing.lease(), 1);
      assert.equal(yield* routing.admit(account), "capacity");
    })
  );
});

test("one grant at a time per account, whatever the provider", async () => {
  await onCopy(
    template,
    Effect.gen(function* oneAccount() {
      const routing = yield* arrangeRouting();
      const first = yield* beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("a", "grant-1")
      );
      const other = yield* beginGrantDrain(routing.lease(), routing.drain, {
        ...drainInput("b", "grant-1"),
        provider: "another-provider",
      });
      assert.equal(other.created, false);
      assert.equal(other.attempt.attemptId, first.attempt.attemptId);
    })
  );
});

test("only the contract's moves are accepted: a started call is never abandoned", async () => {
  await onCopy(
    template,
    Effect.gen(function* table() {
      const routing = yield* arrangeRouting();
      const lease = routing.lease();
      const { attempt } = yield* beginGrantDrain(
        lease,
        routing.drain,
        drainInput("a", "grant-1")
      );
      const prepared = yield* stepGrantDrain(lease, routing.drain, attempt, 1);
      const started = yield* startGrantAttempt(lease, prepared, 2);
      assert.ok(started);
      for (const move of [
        { from: ["started"] as const, to: "abandoned" as const },
        { from: ["started"] as const, to: "prepared" as const },
        { from: ["uncertain"] as const, to: "reconciled" as const },
        { from: [] as const, to: "uncertain" as const },
      ]) {
        assert.equal(
          yield* refusal(moveGrantAttempt(lease, started, { at: 3, ...move })),
          "store"
        );
      }
      const active = yield* findActiveGrantAttempt(routing.pool, account);
      assert.equal(active?.state, "started");
    })
  );
});

const scenario: GrantForecast = {
  demand: [{ at: 1000, units: { quota: 10 } }],
  grants: [
    {
      accountId: account,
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

test("a failure after prepared and before started releases the account", async () => {
  await onCopy(
    template,
    Effect.gen(function* failsBeforeStart() {
      const routing = yield* arrangeRouting();
      let inspections = 0;
      let sent = 0;
      const integration: GrantIntegration = {
        // The second look, just before the call, fails.
        inspect: () =>
          Effect.suspend(() => {
            inspections += 1;
            return inspections === 1
              ? Effect.succeed(scenario)
              : Effect.die(new Error("inspection failed"));
          }),
        reconcile: () => Effect.die(new Error("nothing was sent to reconcile")),
        redeem: () =>
          Effect.sync(() => {
            sent += 1;
            return "accepted" as const;
          }),
      };
      const coordinator = makeGrantCoordinator({
        drain: routing.drain,
        fence: (_key, effect) => effect,
        lease: routing.lease(),
        now: () => 0,
      });
      const exit = yield* Effect.exit(
        coordinator.execute(evaluateGrantPolicy(scenario), integration)
      );
      assert.equal(exit._tag, "Failure");
      assert.equal(sent, 0);
      assert.equal(
        yield* findActiveGrantAttempt(routing.pool, account),
        undefined
      );
      assert.equal(yield* routing.admit(account), "admitted");
    })
  );
});

test("the next execution on the account releases an expired drain whose waiter stopped", async () => {
  await onCopy(
    template,
    Effect.gen(function* stuckThenExecute() {
      const routing = yield* arrangeRouting();
      yield* beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("stuck", "grant-old")
      );
      yield* expire;
      let sent = 0;
      const [grant] = scenario.grants;
      assert.ok(grant);
      const integration: GrantIntegration = {
        inspect: () => Effect.succeed(scenario),
        reconcile: () =>
          Effect.succeed({
            observedAt: 1,
            remainingGrantCount: 0,
            windows: [
              { balance: 100, nextRefillAt: 10_000, windowId: "quota" },
            ],
          }),
        redeem: () =>
          Effect.sync(() => {
            sent += 1;
            return "accepted" as const;
          }),
      };
      const coordinator = makeGrantCoordinator({
        drain: routing.drain,
        fence: (_key, effect) => effect,
        lease: routing.lease(),
        now: () => 0,
      });
      const result = yield* coordinator.execute(
        evaluateGrantPolicy(scenario),
        integration
      );
      assert.notEqual(result.kind, "account_busy");
      assert.equal(sent, 1);
    })
  );
});

test("another provider's attempt on the account waits; this provider never reconciles it", async () => {
  await onCopy(
    template,
    Effect.gen(function* otherProvider() {
      const routing = yield* arrangeRouting();
      const lease = routing.lease();
      const { attempt } = yield* beginGrantDrain(lease, routing.drain, {
        ...drainInput("theirs", "offer"),
        provider: "another-provider",
      });
      const prepared = yield* stepGrantDrain(lease, routing.drain, attempt, 1);
      const started = yield* startGrantAttempt(lease, prepared, 2);
      assert.ok(started);
      yield* moveGrantAttempt(lease, started, {
        at: 3,
        from: ["started"],
        to: "pending_reconciliation",
      });
      let reconciled = 0;
      const integration: GrantIntegration = {
        inspect: () => Effect.succeed(scenario),
        reconcile: () =>
          Effect.sync(() => {
            reconciled += 1;
            return { observedAt: null, remainingGrantCount: null, windows: [] };
          }),
        redeem: () => Effect.succeed("accepted" as const),
      };
      const coordinator = makeGrantCoordinator({
        drain: routing.drain,
        fence: (_key, effect) => effect,
        lease,
        now: () => 0,
      });
      const result = yield* coordinator.execute(
        evaluateGrantPolicy(scenario),
        integration
      );
      assert.equal(result.kind, "account_busy");
      assert.equal(reconciled, 0);
      const still = yield* findActiveGrantAttempt(routing.pool, account);
      assert.equal(still?.state, "pending_reconciliation");
    })
  );
});

test("another provider's prepared attempt was never sent, so this provider's execution releases it", async () => {
  await onCopy(
    template,
    Effect.gen(function* otherPrepared() {
      const routing = yield* arrangeRouting();
      const lease = routing.lease();
      const { attempt } = yield* beginGrantDrain(lease, routing.drain, {
        ...drainInput("theirs", "offer"),
        provider: "another-provider",
      });
      yield* stepGrantDrain(lease, routing.drain, attempt, 1);
      let sent = 0;
      const integration: GrantIntegration = {
        inspect: () => Effect.succeed(scenario),
        reconcile: () =>
          Effect.succeed({
            observedAt: null,
            remainingGrantCount: null,
            windows: [],
          }),
        redeem: () =>
          Effect.sync(() => {
            sent += 1;
            return "accepted" as const;
          }),
      };
      const coordinator = makeGrantCoordinator({
        drain: routing.drain,
        fence: (_key, effect) => effect,
        lease,
        now: () => 0,
      });
      const result = yield* coordinator.execute(
        evaluateGrantPolicy(scenario),
        integration
      );
      assert.notEqual(result.kind, "account_busy");
      assert.equal(sent, 1);
      const sql = yield* SqlClient.SqlClient;
      const [theirs] = yield* sql<{ state: string }>`SELECT state
        FROM watch_grant_attempts WHERE attempt_id = 'theirs'`;
      assert.equal(theirs?.state, "abandoned");
    })
  );
});

test("under a lost lease a redemption refuses before it answers anything", async () => {
  await onCopy(
    template,
    Effect.gen(function* lostLease() {
      const routing = yield* arrangeRouting();
      const coordinator = makeGrantCoordinator({
        drain: routing.drain,
        fence: (_key, effect) => effect,
        lease: routing.lease(),
        now: () => 0,
      });
      yield* routing.takeover();
      const integration: GrantIntegration = {
        inspect: () => Effect.succeed(scenario),
        reconcile: () => Effect.die(new Error("nothing to reconcile")),
        redeem: () => Effect.die(new Error("nothing may be sent")),
      };
      const failure = yield* refusal(
        coordinator.execute(evaluateGrantPolicy(scenario), integration)
      );
      assert.equal(failure, "lease");
    })
  );
});
