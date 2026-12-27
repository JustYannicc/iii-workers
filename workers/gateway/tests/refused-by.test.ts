// Which check of the real runtime and the real recovery refuses a run, as a
// caller that asks is told. Everybody else sees only the refusal.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Exit } from "effect";
import type { Scope } from "effect";
import { SqlClient } from "effect/sql";
import type { IIIWorker } from "iii-effect";
import { RefusedBy, startRuntime } from "iii-effect-adapters/pool-runtime";
import { test } from "vitest";

import { recover } from "../src/team/managed-recovery.ts";
import { postgres } from "./team-postgres.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

const options = () => ({
  pool: randomUUID(),
  owner: randomUUID(),
  ttlMs: 30_000,
  renewMs: 5000,
  drainMs: 1000,
  recover: () => Effect.void,
});

const asked = <A, E, R>(run: Effect.Effect<A, E, R>) =>
  Effect.gen(function* ask() {
    const told: string[] = [];
    const exit = yield* Effect.exit(
      Effect.provideService(run, RefusedBy, (check) => {
        told.push(check);
      })
    );
    return { told, ran: Exit.isSuccess(exit) };
  });

test("the runtime tells which of its checks refused", async () => {
  await Effect.runPromise(
    Effect.gen(function* refusals() {
      let healthy = true;
      const runtime = yield* startRuntime({
        ...options(),
        probe: () => Effect.sync(() => healthy),
      });
      const run = runtime.run(Effect.void);
      assert.deepEqual(yield* asked(run), { told: [], ran: true });
      healthy = false;
      assert.deepEqual(yield* asked(run), { told: ["readiness"], ran: false });
      healthy = true;
      yield* runtime.drain;
      assert.deepEqual(yield* asked(run), { told: ["closed"], ran: false });
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a readiness check that is cut says so first", async () => {
  await Effect.runPromise(
    Effect.gen(function* cut() {
      const runtime = yield* startRuntime({
        ...options(),
        ttlMs: 3000,
        renewMs: 200,
        probe: () => Effect.never,
      });
      assert.deepEqual(yield* asked(runtime.run(Effect.void)), {
        told: ["slow_check", "readiness"],
        ran: false,
      });
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

/** The pool's own recovery and probe under the real runtime. */
const pool = (route = "test") =>
  Effect.gen(function* startPool() {
    const config = configFor(yield* directory);
    const own = { ...config, egress: { ...config.egress, route } };
    const ready =
      yield* Deferred.make<Effect.Success<ReturnType<typeof recover>>>();
    const runtime = yield* startRuntime({
      ...own,
      probe: () =>
        Deferred.await(ready).pipe(Effect.flatMap(({ probe }) => probe)),
      recover: (token) =>
        recover(own, token).pipe(
          Effect.flatMap((found) => Deferred.succeed(ready, found)),
          Effect.asVoid
        ),
    });
    yield* Effect.addFinalizer(() => runtime.fault);
    const { ledger } = yield* Deferred.await(ready);
    return { ledger, run: asked(runtime.run(Effect.void)) };
  });
const prove = async <A, E>(
  body: Effect.Effect<A, E, SqlClient.SqlClient | IIIWorker | Scope.Scope>
) => {
  await Effect.runPromise(
    Effect.gen(function* withVault() {
      const { backend } = yield* vaultFixture;
      yield* Effect.provide(body, backend);
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(20_000))
  );
};

test("the pool's own probe names the ledger, then the lease it checks before the route", async () => {
  await prove(
    Effect.gen(function* named() {
      const sql = yield* SqlClient.SqlClient;
      const { ledger, run } = yield* pool();
      assert.deepEqual(yield* run, {
        told: ["ledger", "readiness"],
        ran: false,
      });
      ledger.healthy = true;
      assert.deepEqual(yield* run, { told: [], ran: true });
      // The database answers, but not about the lease.
      yield* sql`ALTER TABLE pool_leases RENAME TO pool_leases_away`;
      const { told, ran } = yield* run;
      yield* sql`ALTER TABLE pool_leases_away RENAME TO pool_leases`;
      assert.equal(ran, false);
      assert.equal(told[0], "lease");
    })
  );
});

test("a route without a proof is named as the route", async () => {
  await prove(
    Effect.gen(function* named() {
      const { ledger, run } = yield* pool("another");
      ledger.healthy = true;
      assert.deepEqual(yield* run, {
        told: ["route", "readiness"],
        ran: false,
      });
    })
  );
});
