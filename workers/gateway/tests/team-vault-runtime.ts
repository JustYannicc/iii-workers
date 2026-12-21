import "iii-effect/private";
import assert from "node:assert/strict";

import { Clock, Deferred, Effect, Fiber, References } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { check, renew } from "iii-effect-adapters/generation";
import { startRuntime } from "iii-effect-adapters/pool-runtime";

import { recover } from "../src/team/managed-recovery.ts";
import { runTeam, statusHolder } from "../src/team/runtime.ts";
import type { DoorOptions } from "../src/team/transport.ts";
import {
  configFor,
  directory,
  envelope,
  post,
  vaultFixture,
} from "./team-vault-fixture.ts";

export const proveManagedVault = Effect.gen(function* managedVault() {
  const config = configFor(yield* directory);
  const { backend, entered, resume, pause, current, swaps } =
    yield* vaultFixture;
  yield* Effect.gen(function* requests() {
    const sql = yield* SqlClient.SqlClient;
    const recovered =
      yield* Deferred.make<Effect.Success<ReturnType<typeof recover>>>();
    // Freeze only the heartbeat so it cannot lengthen the short lease.
    const scheduler = yield* TestClock.make();
    let ready = false;
    let probes = 0;
    const runtime = yield* startRuntime({
      pool: config.pool,
      owner: config.owner,
      ttlMs: config.ttlMs,
      renewMs: config.renewMs,
      drainMs: config.drainMs,
      recover: (token) =>
        recover(config, token).pipe(
          Effect.flatMap((state) => Deferred.succeed(recovered, state)),
          Effect.asVoid
        ),
      probe: () =>
        Effect.sync(() => {
          probes += 1;
          return ready;
        }),
    }).pipe(Effect.provideService(Clock.Clock, scheduler));
    const state = yield* Deferred.await(recovered);
    yield* state.activate(runtime);
    assert.equal(yield* post(config), 403);
    assert.equal(probes, 1);
    ready = true;
    assert.equal(yield* post(config), 200);
    assert.equal(probes, 2);

    const change = { expected: current(), value: envelope() };
    const { token } = runtime;
    yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() + interval '8 seconds'
      WHERE pool=${token.pool}`;
    yield* check(token);
    assert.equal(yield* post(config, change), 403);
    assert.equal(probes, 3);
    assert.equal(swaps(), 0);
    yield* check(token);

    yield* renew(token, config.ttlMs);
    pause();
    const writing = yield* Effect.forkChild(post(config, change));
    const draining = yield* Effect.gen(function* drainInFlight() {
      yield* Deferred.await(entered).pipe(Effect.timeout(5000));
      assert.equal(probes, 4);
      const drain = yield* Effect.forkChild(runtime.drain, {
        startImmediately: true,
      });
      assert.equal(yield* runtime.ready, false);
      assert.equal(yield* post(config), 403);
      yield* check(token);
      assert.equal(drain.pollUnsafe(), undefined);
      assert.equal(runtime.isStopped(), false);
      return drain;
    }).pipe(Effect.ensuring(Deferred.succeed(resume, undefined)));
    assert.equal(yield* Fiber.join(writing), 200);
    yield* Fiber.join(draining);
    assert.equal(swaps(), 1);
    assert.ok(current() === change.value);
    assert.equal(runtime.isStopped(), true);
    assert.equal(yield* Effect.isFailure(check(token)), true);
    assert.deepEqual(
      yield* sql`SELECT outcome FROM pool_account_audit
      WHERE pool=${token.pool} ORDER BY outcome`,
      [{ outcome: "applied" }, { outcome: "denied" }]
    );
  }).pipe(Effect.provide(backend));
}).pipe(Effect.scoped);

export const proveManagedFreshness = Effect.gen(function* staleListener() {
  const config = configFor(yield* directory);
  const scheduler = yield* TestClock.make();
  const elapsed = yield* TestClock.make();
  const opened = yield* Deferred.make<DoorOptions>();
  const service = yield* Effect.forkChild(
    runTeam(
      config,
      (door) => Deferred.succeed(opened, door).pipe(Effect.as(Effect.never)),
      statusHolder(),
      yield* References.CurrentLoggers
    ).pipe(
      Effect.scoped,
      Effect.provideService(Clock.Clock, {
        ...scheduler,
        monotonicTimeNanos: elapsed.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => elapsed.monotonicTimeNanosUnsafe(),
      })
    )
  );
  const door = yield* Deferred.await(opened).pipe(Effect.timeout(5000));
  // An empty key is rejected locally. A stale runtime must refuse before
  // even that check, without waiting for its next heartbeat.
  yield* elapsed.adjust(config.ttlMs - config.renewMs);
  yield* Effect.promise(async () => {
    await assert.rejects(door.authorize("", new AbortController().signal), {
      name: "StaleOwnerError",
    });
  });
  yield* Fiber.interrupt(service);
}).pipe(Effect.scoped, Effect.provide(testLayer({ name: "pools" })));

const open = (config: ReturnType<typeof configFor>) =>
  Effect.gen(function* managedVault() {
    const ready =
      yield* Deferred.make<Effect.Success<ReturnType<typeof recover>>>();
    const runtime = yield* startRuntime({
      ...config,
      probe: () => Effect.succeed(true),
      recover: (token) =>
        recover(config, token).pipe(
          Effect.flatMap((state) => Deferred.succeed(ready, state)),
          Effect.asVoid
        ),
    });
    yield* Effect.addFinalizer(() => runtime.fault);
    const state = yield* Deferred.await(ready);
    return yield* state.activate(runtime);
  });

export const restorationDeadline = Effect.gen(function* checkDeadline() {
  const config = configFor(yield* directory);
  const { backend } = yield* vaultFixture;
  const clock = yield* TestClock.make();
  const { restored } = yield* open(config).pipe(Effect.provide(backend));
  const sql = yield* SqlClient.SqlClient;
  // PGlite has one connection. Hold it through the grant check and keep
  // the vault probe unreachable until the check has answered.
  yield* sql.reserve;
  const result = yield* Effect.forkChild(
    restored.pipe(Effect.provideService(Clock.Clock, clock)),
    { startImmediately: true }
  );
  yield* clock.adjust(999);
  assert.equal(result.pollUnsafe(), undefined);
  yield* clock.adjust(1);
  assert.equal(yield* Fiber.join(result).pipe(Effect.timeout(1000)), false);
}).pipe(Effect.scoped);

export const managedReads = Effect.gen(function* reads() {
  const config = configFor(yield* directory);
  const vault = yield* vaultFixture;
  const live = yield* Clock.Clock;
  const clock = yield* TestClock.make();
  yield* Effect.gen(function* requests() {
    yield* open(config);
    const claim = { expected: vault.current(), value: envelope() };
    assert.equal(yield* post(config, claim, "missing"), 403);
    assert.equal(vault.swaps(), 0);
    assert.equal(yield* post(config, claim, "claim"), 200);
    assert.equal(vault.current(), claim.value);
    const commit = { expected: claim.value, value: envelope() };
    assert.equal(yield* post(config, commit, "commit"), 200);
    assert.equal(vault.current(), commit.value);
    assert.equal(vault.swaps(), 2);
    vault.stallRead();
    const read = yield* Effect.forkChild(post(config));
    yield* Deferred.await(vault.resolving);
    yield* clock.adjust(4999);
    // Observe the resolver directly. The socket can deliver a refusal later.
    assert.equal(yield* Deferred.isDone(vault.readInterrupted), false);
    yield* clock.adjust(1);
    assert.equal(
      yield* Deferred.await(vault.readInterrupted).pipe(
        Effect.andThen(Fiber.join(read)),
        Effect.timeout(1500),
        Effect.provideService(Clock.Clock, live)
      ),
      403
    );
    assert.equal(vault.swaps(), 2);
    assert.equal(vault.current(), commit.value);
  }).pipe(
    Effect.provide(vault.backend),
    Effect.provideService(Clock.Clock, clock)
  );
}).pipe(Effect.scoped);
