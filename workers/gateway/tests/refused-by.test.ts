// Which check of the real runtime and the real recovery refuses a run, as a
// caller that asks is told. Everybody else sees only the refusal.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Exit } from "effect";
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

test("the pool's own probe names the ledger and the route before the runtime does", async () => {
  await Effect.runPromise(
    Effect.gen(function* named() {
      const config = configFor(yield* directory);
      const { backend } = yield* vaultFixture;
      yield* Effect.gen(function* probes() {
        const ready =
          yield* Deferred.make<Effect.Success<ReturnType<typeof recover>>>();
        const runtime = yield* startRuntime({
          ...config,
          probe: () =>
            Deferred.await(ready).pipe(Effect.flatMap(({ probe }) => probe)),
          recover: (token) =>
            recover(config, token).pipe(
              Effect.flatMap((found) => Deferred.succeed(ready, found)),
              Effect.asVoid
            ),
        });
        yield* Effect.addFinalizer(() => runtime.fault);
        const run = runtime.run(Effect.void);
        assert.deepEqual(yield* asked(run), {
          told: ["ledger", "readiness"],
          ran: false,
        });
        const { ledger } = yield* Deferred.await(ready);
        ledger.healthy = true;
        assert.deepEqual(yield* asked(run), {
          told: ["route", "readiness"],
          ran: false,
        });
      }).pipe(Effect.provide(backend));
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(20_000))
  );
});
