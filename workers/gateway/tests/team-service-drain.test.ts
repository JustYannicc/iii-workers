import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Redacted } from "effect";
import { check } from "iii-effect-adapters/generation";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import { test } from "vitest";

import { startService } from "../src/team/managed-service.ts";
import type { ManagedService } from "../src/team/managed-service.ts";
import { owner as serveOwner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

const config = { database: Redacted.make("unused"), renewMs: 5000 };
type Owner = Parameters<ManagedService>[0];

test("drain revokes a capture before the final seal even if its cancellation cleanup stalls", async () => {
  await Effect.runPromise(
    Effect.gen(function* draining() {
      const entered = yield* Deferred.make<Owner>();
      const cleanup = yield* Deferred.make<undefined>();
      const resume = yield* Deferred.make<undefined>();
      let sealed = false;
      const runtime = yield* startRuntime({
        pool: randomUUID(),
        owner: randomUUID(),
        ttlMs: 30_000,
        renewMs: config.renewMs,
        drainMs: 1000,
        recover: () => Effect.void,
        probe: () => Effect.succeed(true),
        beforeRelease: Effect.gen(function* finalSeal() {
          const owner = yield* Deferred.await(entered);
          sealed = owner.isStopped() && !owner.fresh();
        }),
      });
      const stop = yield* startService(
        (owner) =>
          owner
            .run(
              Deferred.succeed(entered, owner).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() =>
                  Deferred.succeed(cleanup, undefined).pipe(
                    Effect.andThen(Deferred.await(resume))
                  )
                )
              )
            )
            .pipe(Effect.ignoreCause),
        runtime,
        config
      );
      yield* Effect.gen(function* closeService() {
        const owner = yield* Deferred.await(entered);
        assert.equal(owner.fresh(), true);
        stop();
        assert.equal(owner.isStopped(), true);
        assert.equal(owner.fresh(), false);
        // Even before the request gate closes, the next slot must not start.
        let started = false;
        yield* Effect.exit(
          owner.run(
            Effect.sync(() => {
              started = true;
            })
          )
        );
        assert.equal(started, false);
        yield* runtime.drain;
        assert.equal(yield* Deferred.isDone(cleanup), true);
        assert.equal(sealed, true);
        assert.equal(yield* Effect.isFailure(check(runtime.token)), true);
      }).pipe(Effect.ensuring(Deferred.succeed(resume, undefined)));
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("closing the managed listener cancels an in-flight observation and releases the lease", async () => {
  await Effect.runPromise(
    Effect.gen(function* shutdown() {
      const settings = configFor(yield* directory);
      yield* proxySocket(settings);
      const start = yield* Deferred.make<undefined>();
      const entered = yield* Deferred.make<Owner>();
      const done = yield* Deferred.make<undefined>();
      let completed = false;
      const active = yield* serveOwner(
        settings,
        yield* vaultFixture,
        1,
        (owner) =>
          Deferred.await(start).pipe(
            Effect.andThen(
              owner.run(
                Deferred.succeed(entered, owner).pipe(
                  Effect.andThen(Deferred.await(done)),
                  Effect.andThen(() =>
                    Effect.sync(() => {
                      completed = true;
                    })
                  )
                )
              )
            ),
            Effect.ignoreCause
          )
      );
      yield* Deferred.succeed(start, undefined);
      const owner = yield* Deferred.await(entered).pipe(Effect.timeout(3000));
      assert.deepEqual(owner.token, active.token);
      active.service.interruptUnsafe();
      yield* active.stopped.pipe(
        Effect.ensuring(Deferred.succeed(done, undefined))
      );
      assert.equal(active.status.draining, true);
      assert.equal(completed, false);
      assert.equal(owner.fresh(), false);
      assert.equal(yield* Effect.isFailure(check(active.token)), true);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
