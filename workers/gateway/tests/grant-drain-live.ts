// Run against a disposable loopback PostgreSQL only, with synthetic data:
// ROUTING_PG_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres \
//   pnpm exec node workers/gateway/tests/grant-drain-live.ts
// A grant drain and a vault drain on one account at once, through the real
// router and routing's own `liveHolds`, each on its own connection pool,
// while a third pool keeps trying to admit. Every pool name is random;
// each run creates two databases and leaves them behind.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import {
  abandonGrantAttempt,
  drainGrantAttempt,
  migrateGrantStore,
} from "watch/grants";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { DrainTimeout } from "../src/proxy/account-drain.ts";
import { GrantBlocked } from "../src/proxy/grant-check.ts";
import { liveHolds } from "../src/routing/drain.ts";
import { RoutingError, makeRouter } from "../src/routing/router.ts";
import { wireGrants } from "../src/team/grant-wiring.ts";
import { managedExclusions } from "../src/team/managed-recovery.ts";
import {
  connect,
  on,
  route,
  who,
  request,
  open,
} from "./grant-live-fixture.ts";
import type { On } from "./grant-live-fixture.ts";
import { leastPrivilege } from "./grant-roles-live.ts";
import { account, grantInput } from "./team-grant-fixture.ts";

const ROUNDS = 40;

// Observe actual lock contention before letting the first reservation commit.
const begun = (query: Effect.Effect<readonly { ok: boolean }[], unknown>) =>
  Effect.gen(function* waitForRow() {
    for (;;) {
      const [row] = yield* query;
      if (row?.ok === true) {
        return;
      }
      yield* Effect.yieldNow;
    }
  }).pipe(Effect.timeout(10_000));

const round = (
  router: On,
  vault: On,
  grant: On,
  index: number,
  settle: boolean
) =>
  Effect.gen(function* bothDrains() {
    const drainMs = settle ? 20_000 : 1500;
    const token = yield* router(
      Effect.gen(function* lease() {
        yield* createLeaseTable;
        return yield* acquire(`pool-${randomUUID()}`, randomUUID(), 600_000);
      })
    );
    // In `recover`'s order: grants, journal, router, initialize, recovery.
    const grants = yield* router(
      wireGrants(token, { accounts: [account], drainMs })
    );
    assert.ok(grants.drain);
    const vaultFirst = index % 2 === 0;
    const locked = yield* Deferred.make<undefined>();
    const resume = yield* Deferred.make<undefined>();
    const pause: typeof liveHolds = (lease, slot) =>
      liveHolds(lease, slot).pipe(
        Effect.tap(() =>
          Deferred.succeed(locked, undefined).pipe(
            Effect.andThen(Deferred.await(resume)),
            Effect.timeout(10_000),
            Effect.orDie
          )
        )
      );
    const audit = yield* vault(
      accountAudit(token, {
        accounts: [account],
        liveHolds: vaultFirst ? pause : liveHolds,
        drainMs,
        grantPhases: grants.phases,
      })
    );
    const options = { pool: token.pool, generation: token.generation };
    const routing = makeRouter({
      grantExclusions: yield* managedExclusions(token, options, grants.feed),
      ...options,
      check: check(token),
      key: Redacted.make(randomUUID() + randomUUID()),
      inventory: Effect.succeed([route]),
      maxQueue: 8,
      maxWaitMs: 10_000,
      pinMs: 300_000,
      maxAgeMs: 120_000,
    });
    yield* router(routing.initialize);
    yield* router(grants.recover);
    yield* router(routing.recover);

    const live = yield* router(routing.admit(request, open));
    yield* router(routing.checkDispatch(live, who, "version"));
    let swaps = 0;
    const swap = Effect.sync(() => {
      swaps += 1;
      return "applied" as const;
    });
    const vaultDrain = vault(
      Effect.result(audit.perform(account, "account.sign_in", swap))
    );
    const grantDrain = grant(
      Effect.result(
        drainGrantAttempt(
          token,
          { ...grants.drain, liveHolds: vaultFirst ? liveHolds : pause },
          grantInput(randomUUID()),
          Date.now
        )
      )
    );
    const sql = yield* router(SqlClient.SqlClient);
    const first = vaultFirst ? "vault" : "grant";
    const second = vaultFirst ? "grant" : "vault";
    const wait = begun(
      router(sql<{ ok: boolean }>`SELECT EXISTS (
      SELECT 1 FROM pg_stat_activity waiter JOIN pg_stat_activity holder
        ON holder.pid = ANY(pg_blocking_pids(waiter.pid))
      WHERE waiter.application_name=${second} AND holder.application_name=${first}
        AND waiter.wait_event_type='Lock' AND waiter.query LIKE '%gateway_route_state%'
    ) AS ok`)
    );
    // Admissions from the router's connections. One that commits after a
    // drain's row is what this proves cannot happen: a success makes `flip`
    // fail the round with its ticket.
    const refusals = (n: number) =>
      Effect.forEach(
        Array.from({ length: n }),
        () =>
          router(
            Effect.flip(routing.admit(request, open)).pipe(
              Effect.map((failure) =>
                failure instanceof RoutingError ? failure.reason : "other"
              )
            )
          ),
        { concurrency: 2 }
      );
    const holds = router(sql.withTransaction(liveHolds(options, account)));
    const launch = <A, B, E, F>(
      one: Effect.Effect<A, E>,
      two: Effect.Effect<B, F>
    ) =>
      Effect.gen(function* contend() {
        const winner = yield* Effect.forkChild(one);
        yield* Deferred.await(locked).pipe(Effect.timeout(10_000));
        const loser = yield* Effect.forkChild(two);
        yield* wait;
        const racing = yield* Effect.forkChild(refusals(12));
        yield* Deferred.succeed(resume, undefined);
        return [winner, loser, yield* Fiber.join(racing)] as const;
      });
    const [vaultFiber, grantFiber, raced] = vaultFirst
      ? yield* launch(vaultDrain, grantDrain)
      : yield* launch(grantDrain, vaultDrain).pipe(
          Effect.map(([g, v, r]) => [v, g, r] as const)
        );
    const bound = Effect.timeout(drainMs + 5000);
    if (vaultFirst) {
      const refused = yield* Fiber.join(grantFiber).pipe(bound);
      assert.ok(
        refused._tag === "Failure" && refused.failure.reason === "swap_open"
      );
    } else {
      const refused = yield* Fiber.join(vaultFiber).pipe(bound);
      assert.ok(
        refused._tag === "Failure" && refused.failure instanceof GrantBlocked
      );
      assert.equal(refused.failure.reason, "grant_open");
    }
    const [rows] = yield* router(sql<{ swaps: number; grants: number }>`SELECT
      (SELECT count(*)::int FROM pool_account_audit WHERE pool=${token.pool}) AS swaps,
      (SELECT count(*)::int FROM watch_grant_attempts WHERE pool=${token.pool}) AS grants`);
    assert.deepEqual(rows, {
      swaps: Number(vaultFirst),
      grants: Number(!vaultFirst),
    });
    const after = yield* refusals(12);
    for (const reason of [...raced, ...after]) {
      assert.equal(reason, "capacity");
    }
    assert.equal(yield* holds, 1);
    assert.equal(swaps, 0);

    if (settle) {
      yield* router(routing.finish(live, { kind: "completed" }));
    }
    const vaultEnd = yield* Fiber.join(vaultFiber).pipe(bound);
    const grantEnd = yield* Fiber.join(grantFiber).pipe(bound);
    if (vaultFirst) {
      if (settle) {
        assert.equal(vaultEnd._tag, "Success");
      } else {
        assert.ok(
          vaultEnd._tag === "Failure" &&
            vaultEnd.failure instanceof DrainTimeout
        );
      }
      assert.equal(swaps, Number(settle));
    } else {
      assert.ok(grantEnd._tag === "Success");
      assert.equal(grantEnd.success.kind, settle ? "prepared" : "abandoned");
      if (settle) {
        assert.deepEqual(yield* refusals(1), ["capacity"]);
        yield* grant(
          abandonGrantAttempt(token, grantEnd.success.attempt, Date.now())
        );
      }
    }
    if (!settle) {
      yield* router(routing.finish(live, { kind: "completed" }));
    }
    if (vaultFirst) {
      const retry = yield* grantDrain;
      assert.ok(retry._tag === "Success" && retry.success.kind === "prepared");
      yield* grant(
        abandonGrantAttempt(token, retry.success.attempt, Date.now())
      );
    } else {
      assert.equal((yield* vaultDrain)._tag, "Success");
      assert.equal(swaps, 1);
    }
    const next = yield* router(routing.admit(request, open));
    assert.equal(next.account, account);
    yield* router(routing.finish(next, { kind: "never_dispatched" }));
  });

const main = Effect.scoped(
  Effect.gen(function* proofs() {
    const server = on(yield* Layer.build(connect("server")));
    yield* leastPrivilege(server);
    // A fresh database: a grant store left in another schema refuses startup.
    const root = yield* server(SqlClient.SqlClient);
    const database = `rounds_${randomUUID().replaceAll("-", "")}`;
    yield* server(root`CREATE DATABASE ${root(database)}`);
    const at = { database, schema: "public" };
    const router = on(yield* Layer.build(connect("router", at)));
    const vault = on(yield* Layer.build(connect("vault", at)));
    const grant = on(yield* Layer.build(connect("grant", at)));
    // The operator creates the store once, as the table owner.
    yield* router(migrateGrantStore);
    for (let index = 0; index < ROUNDS; index += 1) {
      const settle = index >= 2;
      yield* round(router, vault, grant, index, settle);
      console.log(`round ${index} ${settle ? "settled" : "timed out"}`);
    }
    console.log(
      `PASS ${ROUNDS} rounds: a grant drain and a vault drain on one account, both lock orders observed, exactly one reservation, typed refusal, no admission while held, retry after release`
    );
  })
);

await Effect.runPromise(main);
