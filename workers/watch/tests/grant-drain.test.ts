// A grant redemption waits out live requests on its account, keeps new ones off it, and every
// move is fenced by the router's lease. Synthetic accounts and holds only.
import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, test } from "vitest";

import {
  beginGrantDrain,
  drainGrantAttempt,
  stepGrantDrain,
} from "../src/grants/drain.ts";
import type { GrantDrain } from "../src/grants/drain.ts";
import { GrantUnavailable } from "../src/grants/fence.ts";
import { findGrantAttempt } from "../src/grants/store.ts";
import {
  abandonGrantAttempt,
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

const stateOf = (pool: string, grantId: string) =>
  findGrantAttempt(pool, "synthetic-provider", account, grantId).pipe(
    Effect.map((attempt) => attempt?.state)
  );

test("a live hold keeps the attempt draining; it reaches prepared only once the hold settles", async () => {
  await onCopy(
    template,
    Effect.gen(function* liveHold() {
      const routing = yield* arrangeRouting();
      assert.equal(yield* routing.admit(account), "admitted");
      const begun = yield* beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("first", "grant-1")
      );
      assert.equal(begun.created, true);
      assert.equal(begun.attempt.state, "draining");
      const held = yield* stepGrantDrain(
        routing.lease(),
        routing.drain,
        begun.attempt,
        1
      );
      assert.equal(held.state, "draining");
      // Nothing may start while draining.
      assert.equal(
        yield* startGrantAttempt(routing.lease(), begun.attempt, 1),
        undefined
      );
      yield* routing.settle(account);
      const idle = yield* stepGrantDrain(
        routing.lease(),
        routing.drain,
        begun.attempt,
        2
      );
      assert.equal(idle.state, "prepared");
      assert.equal(idle.generation, routing.lease().generation);
    })
  );
});

test("the drain loop polls until the hold settles, then prepares", async () => {
  await onCopy(
    template,
    Effect.gen(function* loop() {
      const routing = yield* arrangeRouting();
      assert.equal(yield* routing.admit(account), "admitted");
      const second = yield* Deferred.make<undefined>();
      const drain: GrantDrain = {
        ...routing.drain,
        liveHolds: (lease, slot) =>
          routing.drain
            .liveHolds(lease, slot)
            .pipe(
              Effect.tap(() =>
                routing.counted() === 3
                  ? Deferred.succeed(second, undefined)
                  : Effect.void
              )
            ),
      };
      const fiber = yield* Effect.forkChild(
        drainGrantAttempt(
          routing.lease(),
          drain,
          drainInput("loop", "grant-1"),
          () => 0
        )
      );
      // One count for the insert, two steps that still saw the hold.
      yield* Deferred.await(second);
      assert.equal(yield* stateOf(routing.pool, "grant-1"), "draining");
      yield* routing.settle(account);
      const result = yield* Fiber.join(fiber);
      assert.equal(result.kind, "prepared");
      assert.equal(yield* stateOf(routing.pool, "grant-1"), "prepared");
    })
  );
});

test("new requests for the account are refused from the draining commit until the attempt ends", async () => {
  await onCopy(
    template,
    Effect.gen(function* capacity() {
      const routing = yield* arrangeRouting();
      const { attempt } = yield* beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("busy", "grant-1")
      );
      assert.equal(yield* routing.admit(account), "capacity");
      assert.equal(yield* routing.admit("slot-b"), "admitted");
      const prepared = yield* stepGrantDrain(
        routing.lease(),
        routing.drain,
        attempt,
        1
      );
      assert.equal(prepared.state, "prepared");
      assert.equal(yield* routing.admit(account), "capacity");
      yield* abandonGrantAttempt(routing.lease(), attempt, 2);
      assert.equal(yield* routing.admit(account), "admitted");
    })
  );
});

test("a drain past its bound is abandoned, and the same grant may drain again", async () => {
  await onCopy(
    template,
    Effect.gen(function* bound() {
      const sql = yield* SqlClient.SqlClient;
      const routing = yield* arrangeRouting();
      yield* routing.admit(account);
      const { attempt } = yield* beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("late", "grant-1")
      );
      yield* routing.settle(account);
      // The bound ran out: even with no holds left, it gives up rather than prepare late.
      yield* sql`UPDATE watch_grant_attempts
        SET drain_deadline = pg_catalog.clock_timestamp() - interval '1 second'`;
      const stepped = yield* stepGrantDrain(
        routing.lease(),
        routing.drain,
        attempt,
        1
      );
      assert.equal(stepped.state, "abandoned");
      assert.equal(yield* routing.admit(account), "admitted");
      const again = yield* beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("again", "grant-1")
      );
      assert.equal(again.created, true);
    })
  );
});

test("a duplicate grant id drains once; another grant on a busy account waits its turn", async () => {
  await onCopy(
    template,
    Effect.gen(function* duplicate() {
      const routing = yield* arrangeRouting();
      const first = yield* beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("one", "grant-1")
      );
      const repeat = yield* beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("two", "grant-1")
      );
      assert.equal(repeat.created, false);
      assert.equal(repeat.attempt.attemptId, first.attempt.attemptId);
      const other = yield* beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("three", "grant-2")
      );
      assert.equal(other.created, false);
      assert.equal(other.attempt.attemptId, first.attempt.attemptId);
    })
  );
});

test("a stale generation cannot begin, step, start or abandon an attempt", async () => {
  await onCopy(
    template,
    Effect.gen(function* stale() {
      const routing = yield* arrangeRouting();
      const old = routing.lease();
      const { attempt } = yield* beginGrantDrain(
        old,
        routing.drain,
        drainInput("old", "grant-1")
      );
      const prepared = yield* stepGrantDrain(old, routing.drain, attempt, 1);
      const next = yield* routing.takeover();
      assert.equal(
        yield* refusal(stepGrantDrain(old, routing.drain, attempt, 2)),
        "lease"
      );
      assert.equal(
        yield* refusal(startGrantAttempt(old, prepared, 2)),
        "lease"
      );
      assert.equal(
        yield* refusal(abandonGrantAttempt(old, prepared, 2)),
        "lease"
      );
      assert.equal(
        yield* refusal(
          beginGrantDrain(
            old,
            routing.drain,
            drainInput("x", "grant-2", "slot-b")
          )
        ),
        "lease"
      );
      // The new owner may not start the old owner's attempt outside recovery either.
      assert.equal(yield* startGrantAttempt(next, prepared, 3), undefined);
      assert.equal(yield* stateOf(routing.pool, "grant-1"), "prepared");
    })
  );
});

test("the drain refuses an account the pool does not serve, an unbounded wait and a bad count", async () => {
  await onCopy(
    template,
    Effect.gen(function* invalid() {
      const routing = yield* arrangeRouting();
      const lease = routing.lease();
      const input = drainInput("bad", "grant-1");
      const cases: readonly GrantDrain[] = [
        { ...routing.drain, accounts: ["slot-b"] },
        { ...routing.drain, drainMs: 0 },
        { ...routing.drain, drainMs: 120_001 },
        // Locks route state as liveHolds does, then answers a count that cannot be.
        {
          ...routing.drain,
          liveHolds: (token, slot) =>
            routing.drain.liveHolds(token, slot).pipe(Effect.as(-1)),
        },
        {
          ...routing.drain,
          liveHolds: () => Effect.fail("route state refused"),
        },
      ];
      for (const drain of cases) {
        assert.equal(
          yield* refusal(beginGrantDrain(lease, drain, input)),
          "routing"
        );
      }
      // A count that skipped the route state's row lock is out of order.
      const unlocked: GrantDrain = {
        ...routing.drain,
        liveHolds: () => Effect.succeed(0),
      };
      assert.equal(
        yield* refusal(beginGrantDrain(lease, unlocked, input)),
        "routing"
      );
      assert.equal(yield* stateOf(routing.pool, "grant-1"), undefined);
      const capped = { ...routing.drain, drainMs: 120_000 };
      assert.equal(
        (yield* beginGrantDrain(lease, capped, input)).created,
        true
      );
    })
  );
});

test("a slot name in another pool is another account: it neither blocks nor is excluded here", async () => {
  await onCopy(
    template,
    Effect.gen(function* pools() {
      const here = yield* arrangeRouting();
      const there = yield* arrangeRouting();
      const theirs = yield* beginGrantDrain(
        there.lease(),
        there.drain,
        drainInput("theirs", "grant-1")
      );
      assert.equal(theirs.created, true);
      assert.equal(yield* here.admit(account), "admitted");
      assert.equal(yield* there.admit(account), "capacity");
      const ours = yield* beginGrantDrain(
        here.lease(),
        here.drain,
        drainInput("ours", "grant-1")
      );
      assert.equal(ours.created, true);
      assert.equal(ours.attempt.pool, here.pool);
    })
  );
});

test("outside recovery, a new owner cannot step an older drain, and nothing abandons a started attempt", async () => {
  await onCopy(
    template,
    Effect.gen(function* boundaries() {
      const routing = yield* arrangeRouting();
      const old = routing.lease();
      const draining = yield* beginGrantDrain(
        old,
        routing.drain,
        drainInput("d", "grant-1")
      );
      const other = {
        ...routing.drain,
        accounts: [...routing.drain.accounts, "slot-c"],
      };
      const begun = yield* beginGrantDrain(
        old,
        other,
        drainInput("s", "grant-2", "slot-c")
      );
      const prepared = yield* stepGrantDrain(old, other, begun.attempt, 1);
      const started = yield* startGrantAttempt(old, prepared, 2);
      assert.ok(started);
      assert.equal(yield* abandonGrantAttempt(old, started, 3), undefined);
      const next = yield* routing.takeover();
      assert.equal(
        yield* refusal(
          stepGrantDrain(next, routing.drain, draining.attempt, 4)
        ),
        "store"
      );
      assert.equal(yield* stateOf(routing.pool, "grant-1"), "draining");
    })
  );
});
