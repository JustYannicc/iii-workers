// Run from routing-journal-live.ts on its disposable PostgreSQL instance.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import type { Generation } from "iii-effect-adapters/generation";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { liveHolds } from "../src/routing/drain.ts";
import type { Request, Router } from "../src/routing/router.ts";

export type On = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>
) => Effect.Effect<A, E>;
type Start = (
  accounts: readonly string[]
) => Effect.Effect<{ token: Generation; routing: Router }, unknown>;

const open = () => Effect.void;
const account = "one";
const drain = { accounts: [account], drainMs: 30_000, liveHolds };
const claim = { step: "claim", digest: "a".repeat(64) } as const;
const commit = { ...claim, step: "commit" } as const;

// Observe the actual blocked backend before releasing the writer. Waiting
// for an arbitrary duration would also pass if admission started too late.
const waitForAdmission = (writer: number) =>
  Effect.gen(function* blockedRouter() {
    const sql = yield* SqlClient.SqlClient;
    for (;;) {
      const rows = yield* sql`SELECT 1 FROM pg_stat_activity
        WHERE application_name='router' AND wait_event_type='Lock'
        AND ${writer}::int = ANY(pg_blocking_pids(pid))`;
      if (rows.length > 0) {
        return;
      }
      yield* Effect.yieldNow;
    }
  }).pipe(Effect.timeout("10 seconds"));

const race = (router: On, vault: On, start: Start, request: Request) =>
  Effect.gen(function* draining() {
    const { token, routing } = yield* start([account]);
    const pinned = { ...request, sessionId: randomUUID() };
    const first = yield* router(routing.admit(pinned, open));
    yield* router(routing.finish(first, { kind: "completed" }));
    const sql = yield* router(SqlClient.SqlClient);
    const state = sql<{
      body: string;
    }>`SELECT body FROM gateway_route_state WHERE pool=${token.pool}`;
    const live = yield* router(routing.admit(request, open));
    yield* router(
      routing.checkDispatch(live, request.principal, request.model)
    );
    const [active] = yield* router(state);
    assert.ok(active);
    const locked = yield* Deferred.make<number>();
    const proceed = yield* Deferred.make<undefined>();
    const counts: number[] = [];
    const audit = yield* vault(
      accountAudit(token, {
        ...drain,
        liveHolds: (owner, slot) =>
          Effect.gen(function* pauseAfterLock() {
            const count = yield* liveHolds(owner, slot);
            counts.push(count);
            if (counts.length === 1) {
              const writer = yield* SqlClient.SqlClient;
              const [row] = yield* writer<{
                pid: number;
              }>`SELECT pg_backend_pid() AS pid`;
              assert.ok(row);
              yield* Deferred.succeed(locked, row.pid);
              yield* Deferred.await(proceed);
            }
            return count;
          }),
      })
    );
    let swaps = 0;
    const swap = Effect.sync(() => {
      swaps += 1;
      return "applied" as const;
    });
    const change = yield* Effect.forkChild(
      audit.perform(account, "refresh", swap, claim)
    );
    const waiting = yield* Effect.gen(function* contend() {
      const writer = yield* Deferred.await(locked).pipe(
        Effect.timeout("10 seconds")
      );
      assert.deepEqual(counts, [1]);
      const admission = yield* Effect.forkChild(
        Effect.flip(router(routing.admit(request, open)))
      );
      yield* vault(waitForAdmission(writer));
      assert.equal(admission.pollUnsafe(), undefined);
      return admission;
    }).pipe(Effect.ensuring(Deferred.succeed(proceed, undefined)));
    assert.equal((yield* Fiber.join(waiting)).reason, "capacity");
    console.log(
      "PASS competing admission waits for the writer and sees its exclusion"
    );
    const rows = sql`SELECT phase,outcome FROM pool_account_audit WHERE pool=${token.pool}`;
    assert.deepEqual(yield* router(rows), [
      { phase: "draining", outcome: null },
    ]);
    assert.equal(swaps, 0);
    console.log(
      "PASS admission committed first is counted and prevents a swap"
    );
    assert.deepEqual(
      yield* router(
        sql`SELECT body::jsonb->'pins'->0->>'account' AS pinned FROM gateway_route_state WHERE pool=${token.pool}`
      ),
      [{ pinned: account }]
    );
    assert.equal(
      (yield* Effect.flip(router(routing.admit(pinned, open)))).reason,
      "capacity"
    );
    assert.equal(swaps, 0);
    console.log("PASS a pinned session cannot enter a draining account");
    yield* router(routing.finish(live, { kind: "completed" }));
    yield* Fiber.join(change);
    assert.equal(swaps, 1);
    assert.equal(counts.at(-1), 0);
    assert.deepEqual(yield* router(rows), [
      { phase: "claimed", outcome: null },
    ]);
    assert.equal(
      (yield* Effect.flip(router(routing.admit(request, open)))).reason,
      "capacity"
    );

    // An idle slot has no ticket. Replay the earlier active snapshot only
    // inside this transaction to exercise the last check against a claim.
    yield* router(
      sql.withTransaction(
        Effect.gen(function* staleTicket() {
          const [idle] = yield* state;
          assert.ok(idle);
          yield* sql`UPDATE gateway_route_state SET body=${active.body} WHERE pool=${token.pool}`;
          const refused = yield* Effect.flip(
            routing.checkDispatch(live, request.principal, request.model)
          );
          assert.equal(refused.reason, "capacity");
          yield* sql`UPDATE gateway_route_state SET body=${idle.body} WHERE pool=${token.pool}`;
        })
      )
    );
    console.log(
      "PASS checkDispatch refuses an active ticket on a claimed account"
    );
    yield* audit.perform(account, "refresh", swap, commit);
    assert.equal(swaps, 2);
    assert.deepEqual(yield* router(rows), [
      { phase: "pending", outcome: "applied" },
    ]);
    const after = yield* router(routing.admit(request, open));
    assert.equal(after.account, account);
    yield* router(routing.finish(after, { kind: "never_dispatched" }));
    console.log("PASS the claim excludes admissions until the matching commit");
  });

export const proveManagedDrain = (
  router: On,
  vault: On,
  start: Start,
  request: Request
) =>
  Effect.gen(function* managedDrain() {
    yield* race(router, vault, start, request);
    const accounts = ["one", "two"];
    const { token, routing } = yield* start(accounts);
    const first = yield* router(routing.admit(request, open));
    const other = accounts.find((name) => name !== first.account);
    assert.ok(other !== undefined);
    const audit = yield* vault(accountAudit(token, { ...drain, accounts }));
    const swap = Effect.succeed("applied" as const);
    yield* audit.perform(other, "refresh", swap, claim);
    let attempts = 0;
    const refused = yield* Effect.flip(
      router(
        routing.retry(
          first,
          { kind: "rejected", retryAfterSeconds: 5 },
          request,
          () =>
            Effect.sync(() => {
              attempts += 1;
            }),
          Effect.void
        )
      )
    );
    assert.equal(refused.reason, "capacity");
    assert.equal(attempts, 0);
    assert.ok(
      (yield* router(routing.snapshot)).streams.every((row) => row.count === 0)
    );
    yield* audit.perform(other, "refresh", swap, commit);
    const available = yield* router(routing.admit(request, open));
    assert.equal(available.account, other);
    yield* router(routing.finish(available, { kind: "never_dispatched" }));
    console.log("PASS retry cannot reselect the claimed alternative");
  });
