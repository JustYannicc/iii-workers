// The exclusion feed routers read, recovery after a takeover, and what an operator and the logs
// may see. Synthetic accounts only.
import assert from "node:assert/strict";

import { Effect, Logger, References } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, test } from "vitest";

import { beginGrantDrain, stepGrantDrain } from "../src/grants/drain.ts";
import type { GrantDrain } from "../src/grants/drain.ts";
import { grantPhases, watchExclusions } from "../src/grants/exclusions.ts";
import { GrantUnavailable } from "../src/grants/fence.ts";
import type { GrantLease } from "../src/grants/fence.ts";
import { findActiveGrantAttempt } from "../src/grants/store.ts";
import type { GrantAttemptState } from "../src/grants/store.ts";
import {
  moveGrantAttempt,
  recoverGrantAttempts,
  startGrantAttempt,
} from "../src/grants/transitions.ts";
import { arrangeRouting, drainInput, onCopy } from "./support/grant-routing.ts";
import { startPostgres } from "./support/pglite.ts";

const template = await startPostgres();
afterAll(async () => {
  await template.close();
});

// As a router reads it: lease check, the route state's row lock, then the feed.
const routerRead = (
  lease: Pick<GrantLease, "pool" | "generation">,
  lock = true
) =>
  Effect.gen(function* read() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* underLock() {
        if (lock) {
          yield* sql`SELECT 1 FROM gateway_route_state WHERE pool = ${lease.pool} FOR UPDATE`;
        }
        return yield* watchExclusions(lease);
      })
    );
  });

const refused = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(
    Effect.map((failure) => {
      assert.ok(failure instanceof GrantUnavailable);
      return failure.reason;
    })
  );

const slots = [
  "s-draining",
  "s-prepared",
  "s-started",
  "s-pending",
  "s-uncertain",
  "s-held",
];

test("a pool with grants starts: a migrated, empty store excludes nothing", async () => {
  await onCopy(
    template,
    Effect.gen(function* starts() {
      const routing = yield* arrangeRouting();
      assert.deepEqual(yield* routerRead(routing.lease()), []);
    })
  );
});

test("the feed fails closed on a missing table and on a generation mismatch", async () => {
  await onCopy(
    template,
    Effect.gen(function* missing() {
      const routing = yield* arrangeRouting({ migrate: false });
      assert.equal(yield* refused(routerRead(routing.lease())), "store");
    })
  );
  await onCopy(
    template,
    Effect.gen(function* mismatch() {
      const sql = yield* SqlClient.SqlClient;
      const routing = yield* arrangeRouting();
      const lease = routing.lease();
      const ahead = { generation: lease.generation + 1, pool: lease.pool };
      assert.equal(yield* refused(routerRead(ahead)), "lease");
      yield* routing.takeover();
      assert.equal(yield* refused(routerRead(lease)), "lease");
      // A row a newer owner wrote also means this lease is stale.
      const current = routing.lease();
      yield* beginGrantDrain(
        current,
        routing.drain,
        drainInput("a", "grant-1")
      );
      yield* sql`UPDATE watch_grant_attempts SET generation = generation + 1`;
      assert.equal(yield* refused(routerRead(current)), "lease");
    })
  );
});

test("the feed refuses without the route lock, outside READ COMMITTED, when shadowed or orphaned", async () => {
  await onCopy(
    template,
    Effect.gen(function* guards() {
      const sql = yield* SqlClient.SqlClient;
      const routing = yield* arrangeRouting();
      const lease = routing.lease();
      assert.equal(yield* refused(routerRead(lease, false)), "routing");
      const repeatable = sql.withTransaction(
        Effect.gen(function* isolated() {
          yield* sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
          yield* sql`SELECT 1 FROM gateway_route_state WHERE pool = ${lease.pool} FOR UPDATE`;
          return yield* watchExclusions(lease);
        })
      );
      assert.equal(yield* refused(repeatable), "store");
      // A row from before owners were recorded cannot be placed in any pool.
      yield* sql`INSERT INTO watch_grant_attempts (attempt_id, account_id, grant_id, provider,
        state, created_at, updated_at, before_state, expected_state)
        VALUES ('legacy', 'old', 'g', 'p', 'started', 0, 0, '{}', '{}')`;
      assert.equal(yield* refused(routerRead(lease)), "store");
      yield* sql`DELETE FROM watch_grant_attempts`;
      // Another table of the same name earlier in the search path is not the one routers read.
      yield* sql`CREATE SCHEMA shadow`;
      // The generation mark is read and written beside the route state too.
      yield* sql`CREATE TABLE shadow.watch_grant_feed (LIKE public.watch_grant_feed)`;
      yield* sql`SET search_path TO shadow, public`;
      assert.equal(yield* refused(routerRead(lease)), "store");
      yield* sql`RESET search_path`;
      assert.deepEqual(yield* routerRead(lease), []);
      yield* sql`CREATE TABLE shadow.watch_grant_attempts (LIKE public.watch_grant_attempts)`;
      yield* sql`SET search_path TO shadow, public`;
      assert.equal(yield* refused(routerRead(lease)), "store");
      // Reads do not follow the search path to it either.
      assert.equal(
        yield* refused(findActiveGrantAttempt(lease.pool, "slot-a")),
        "store"
      );
      assert.equal(yield* refused(grantPhases(lease.pool)), "store");
    })
  );
});

const build = (routing: Effect.Success<ReturnType<typeof arrangeRouting>>) =>
  Effect.gen(function* states() {
    const lease = routing.lease();
    const drain: GrantDrain = { ...routing.drain, accounts: slots };
    const begin = (slot: string) =>
      beginGrantDrain(
        lease,
        drain,
        drainInput(`attempt-${slot}`, `grant-${slot}`, slot)
      ).pipe(Effect.map(({ attempt }) => attempt));
    const prepare = (slot: string) =>
      Effect.flatMap(begin(slot), (attempt) =>
        stepGrantDrain(lease, drain, attempt, 1)
      );
    const start = (slot: string) =>
      Effect.flatMap(prepare(slot), (attempt) =>
        Effect.map(
          startGrantAttempt(lease, attempt, 2),
          (moved) => moved ?? attempt
        )
      );
    const settle = (
      slot: string,
      to: GrantAttemptState,
      from: GrantAttemptState = "started"
    ) =>
      Effect.flatMap(start(slot), (attempt) =>
        moveGrantAttempt(lease, attempt, { at: 3, from: [from], to })
      );
    yield* begin("s-draining");
    yield* prepare("s-prepared");
    yield* start("s-started");
    yield* settle("s-pending", "pending_reconciliation");
    yield* settle("s-uncertain", "uncertain");
    const pending = yield* findActiveGrantAttempt(routing.pool, "s-pending");
    assert.ok(pending);
    yield* settle("s-held", "pending_reconciliation");
    const held = yield* findActiveGrantAttempt(routing.pool, "s-held");
    assert.ok(held);
    yield* moveGrantAttempt(lease, held, {
      at: 4,
      from: ["pending_reconciliation"],
      quarantineReason: "provider_state_inconclusive",
      to: "quarantined",
    });
  });

test("every active state excludes its account on every provider", async () => {
  await onCopy(
    template,
    Effect.gen(function* everyState() {
      const routing = yield* arrangeRouting();
      yield* build(routing);
      const excluded = yield* routerRead(routing.lease());
      assert.deepEqual(
        excluded.map((slot) => `${slot.provider}:${slot.account}`).toSorted(),
        slots.map((slot) => `*:${slot}`).toSorted()
      );
    })
  );
});

test("after a crash at each state, recovery follows the contract", async () => {
  await onCopy(
    template,
    Effect.gen(function* crash() {
      const sql = yield* SqlClient.SqlClient;
      const routing = yield* arrangeRouting();
      yield* build(routing);
      const next = yield* routing.takeover();
      const { reconcile } = yield* recoverGrantAttempts(next, 10);
      assert.deepEqual(
        reconcile.map((attempt) => [attempt.accountId, attempt.generation]),
        [["s-pending", next.generation]]
      );
      const rows = yield* sql<{
        account_id: string;
        state: string;
      }>`SELECT account_id, state
        FROM watch_grant_attempts ORDER BY account_id`;
      assert.deepEqual(
        Object.fromEntries(rows.map((row) => [row.account_id, row.state])),
        {
          "s-draining": "abandoned",
          "s-held": "quarantined",
          "s-pending": "pending_reconciliation",
          "s-prepared": "abandoned",
          "s-started": "uncertain",
          "s-uncertain": "uncertain",
        }
      );
      const excluded = yield* routerRead(next);
      assert.deepEqual(excluded.map((slot) => slot.account).toSorted(), [
        "s-held",
        "s-pending",
        "s-started",
        "s-uncertain",
      ]);
      // Running it again changes nothing.
      assert.deepEqual((yield* recoverGrantAttempts(next, 11)).reconcile, []);
    })
  );
});

test("the operator signal and every log event carry the slot and phase only", async () => {
  const annotated: string[][] = [];
  const logged: string[] = [];
  const capture = Logger.layer([
    Logger.make(({ fiber }) => {
      const annotations = fiber.getRef(References.CurrentLogAnnotations);
      annotated.push(Object.keys(annotations).toSorted());
      logged.push(String(annotations.phase));
    }),
  ]);
  await onCopy(
    template,
    Effect.gen(function* signal() {
      const routing = yield* arrangeRouting();
      yield* build(routing);
      const phases = yield* grantPhases(routing.pool);
      assert.equal(phases.length, slots.length);
      for (const phase of phases) {
        assert.deepEqual(Object.keys(phase).toSorted(), ["phase", "slot"]);
      }
      const next = yield* routing.takeover();
      yield* recoverGrantAttempts(next, 10);
      const failure = yield* Effect.flip(
        routerRead({ generation: 0, pool: routing.pool })
      );
      assert.ok(failure instanceof GrantUnavailable);
      assert.ok(!String(failure).includes("s-"));
      assert.ok(!JSON.stringify(failure).includes("s-"));
    }).pipe(Effect.provide(capture))
  );
  for (const keys of annotated) {
    assert.deepEqual(keys, ["phase", "slot"]);
  }
  // A drain's start (picked by policy) and recovery (at startup) only: a drain's end and what
  // follows it would be stamped just after someone's last request on the account.
  const expected: string[] = [
    ...slots.map(() => "draining"),
    "abandoned",
    "abandoned",
    "uncertain",
  ];
  assert.deepEqual(logged.toSorted(), expected.toSorted());
});
