import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import {
  Clock,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Logger,
  References,
} from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { check, LeaseLost, release } from "iii-effect-adapters/generation";
import { startRuntime, WriterLifetime } from "iii-effect-adapters/pool-runtime";
import { test } from "vitest";

import { GrantsUnavailable } from "../src/team/grant-recovery.ts";
import {
  admissionStatus,
  managedExclusions,
  managedLayer,
  runtimeStartupCode,
  runTeam,
  statusHolder,
  stopOnFault,
} from "../src/team/runtime.ts";
import { UsageStorageMismatch } from "../src/team/usage-storage.ts";
import { postgres } from "./team-postgres.ts";
import { configFor, directory } from "./team-vault-fixture.ts";
import {
  managedReads,
  restorationDeadline,
  proveManagedFreshness,
  proveManagedVault,
} from "./team-vault-runtime.ts";
import { collectSignals } from "./writer-signals.ts";

const yes = async () => await Promise.resolve(true);
const no = async () => await Promise.resolve(false);

const initialStartupCode = (
  error: Error | undefined,
  fault: "writer_defect" | undefined
) => runtimeStartupCode(error, fault, false);
const recoveryStartupCode = (error: Error | undefined) =>
  runtimeStartupCode(error, undefined, true);

test("startup refusal groups preserve the exact typed producer boundary", () => {
  assert.equal(initialStartupCode(undefined, undefined), undefined);
  assert.equal(recoveryStartupCode(undefined), 76);
  assert.equal(initialStartupCode(new LeaseLost(), undefined), 74);
  assert.equal(initialStartupCode(new LeaseLost(), "writer_defect"), 70);
  assert.equal(initialStartupCode(new Error("database"), undefined), undefined);
  assert.equal(
    recoveryStartupCode(
      new UsageStorageMismatch({ table: "gateway_usage_progress" })
    ),
    75
  );
  assert.equal(
    recoveryStartupCode(new GrantsUnavailable({ reason: "layout" })),
    75
  );
  assert.equal(
    recoveryStartupCode(new GrantsUnavailable({ reason: "database" })),
    76
  );
  assert.equal(recoveryStartupCode(new Error("database")), 76);
});

test.each(["during", "after"])(
  "lease loss %s recovery keeps the ownership refusal",
  async (timing) => {
    const failure = await Effect.runPromise(
      startRuntime({
        pool: randomUUID(),
        owner: randomUUID(),
        ttlMs: 30_000,
        renewMs: 5000,
        drainMs: 1000,
        recover: (token) =>
          release(token).pipe(
            Effect.andThen(timing === "during" ? check(token) : Effect.void)
          ),
        probe: () => Effect.succeed(true),
      }).pipe(Effect.scoped, Effect.flip, Effect.provide(postgres))
    );
    assert.ok(failure instanceof LeaseLost);
    assert.equal(runtimeStartupCode(failure, undefined, true), 74);
  }
);

test("an existing lease blocks the second writer with the lease refusal group", async () => {
  const base = {
    pool: "startup-refusal-pool",
    ttlMs: 30_000,
    renewMs: 5000,
    drainMs: 1000,
    recover: () => Effect.void,
    probe: () => Effect.succeed(true),
  };
  const reports: number[] = [];
  await Effect.runPromise(
    Effect.gen(function* leaseRefusal() {
      yield* startRuntime({ ...base, owner: randomUUID() });
      const result = yield* Effect.flip(
        runTeam(
          { ...configFor(yield* directory), pool: base.pool, pauseMs: 0 },
          () => Effect.succeed(Effect.never),
          statusHolder(),
          new Set(),
          undefined,
          undefined,
          (code) => {
            reports.push(code);
          }
        )
      );
      assert.ok(result instanceof LeaseLost);
      assert.deepEqual(reports, [74]);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(postgres, testLayer())))
  );
});

test("readiness cannot survive a fault or drain during a dependency check", async () => {
  const status = statusHolder();
  const ledger = { healthy: false };
  let stopped = false;
  const runtime = { isStopped: () => stopped };
  const probe = async (ready = yes, access = yes) =>
    await admissionStatus(status, runtime, ledger, ready, access);
  assert.equal(await status.probe(), "starting");
  assert.equal(await probe(), "ledger_unavailable");
  ledger.healthy = true;
  assert.equal(await probe(no), "starting");
  assert.equal(await probe(yes, no), "access_unavailable");
  assert.equal(await probe(), undefined);
  assert.equal(
    await probe(
      async () => {
        status.draining = true;
        return await yes();
      },
      async () => await Promise.reject(new Error("unexpected Access check"))
    ),
    "draining"
  );
  status.draining = false;
  assert.equal(
    await probe(yes, async () => {
      stopped = true;
      return await yes();
    }),
    "stopped"
  );
});

test("only the first fault logs its phase without caller or lease annotations", async () => {
  let stopped = false;
  const owner = randomUUID();
  const generation = 753_921;
  const logs: string[] = [];
  const messages: string[] = [];
  await Effect.runPromise(
    Effect.gen(function* faults() {
      const fault = stopOnFault(
        {
          fault: Effect.sync(() => {
            stopped = true;
          }),
          isStopped: () => stopped,
        },
        yield* References.CurrentLoggers
      );
      yield* fault("admission_unknown");
      yield* fault("settlement_failed");
    }).pipe(
      Effect.annotateLogs({ owner, generation }),
      Effect.withLogSpan(owner),
      Effect.provide(
        Logger.layer([
          Logger.make(({ message, fiber }) => {
            messages.push(JSON.stringify(message));
            logs.push(
              JSON.stringify([
                message,
                fiber.getRef(References.CurrentLogAnnotations),
                fiber.getRef(References.CurrentLogSpans),
              ])
            );
          }),
        ])
      )
    )
  );
  assert.equal(stopped, true);
  assert.equal(messages.length, 1);
  assert.match(messages[0] ?? "", /admission_unknown/u);
  assert.ok(!JSON.stringify(logs).includes(owner));
  assert.ok(!JSON.stringify(logs).includes(String(generation)));
});

test.each([
  "admission_unknown",
  "admission_deadline",
  "retry_unknown",
  "retry_deadline",
  "settlement_failed",
  "settlement_deadline",
] as const)(
  "records %s before closing the gate and ignores the next fault",
  async (phase) => {
    const { signals, faults } = collectSignals();
    let stopped = false;
    const fault = stopOnFault(
      {
        isStopped: () => stopped,
        fault: Effect.sync(() => {
          assert.deepEqual(faults, [phase]);
          stopped = true;
        }),
      },
      new Set(),
      signals
    );
    await Effect.runPromise(
      fault(phase).pipe(Effect.andThen(fault("retry_unknown")))
    );
    assert.equal(stopped, true);
    assert.deepEqual(faults, [phase]);
  }
);

test("a planned cut cannot hide a subsequent settlement failure", async () => {
  const { signals, faults } = collectSignals();
  const fault = stopOnFault(
    { isStopped: () => true, fault: Effect.void },
    new Set(),
    signals
  );
  await Effect.runPromise(fault("settlement_failed"));
  assert.deepEqual(faults, ["settlement_failed"]);
});

test("a failed managed startup never opens the door or exposes configuration", async () => {
  const canary = randomUUID();
  let opened = false;
  const status = statusHolder();
  const layer = managedLayer(
    () => {
      throw new Error(canary);
    },
    () => {
      opened = true;
      throw new Error(canary);
    },
    status
  );
  const error = await Effect.runPromise(
    Layer.build(layer).pipe(
      Effect.scoped,
      Effect.flip,
      Effect.provide(testLayer())
    )
  );
  assert.equal(error._tag, "TeamUnavailable");
  assert.ok(!JSON.stringify(error).includes(canary));
  assert.equal(opened, false);
  assert.equal(await status.probe(), "starting");
});

test("startup refuses mismatched journal pools and route generations before any SQL", async () => {
  const token = { pool: randomUUID(), generation: 3, owner: randomUUID() };
  await Effect.runPromise(
    Effect.gen(function* startup() {
      const exclusions = yield* managedExclusions(token, {
        pool: token.pool,
        generation: token.generation,
      });
      assert.ok(Effect.isEffect(exclusions));
      for (const options of [
        { pool: randomUUID(), generation: token.generation },
        { pool: token.pool, generation: token.generation + 1 },
      ]) {
        const result = yield* Effect.result(managedExclusions(token, options));
        assert.ok(result._tag === "Failure");
        assert.equal(result.failure._tag, "TeamUnavailable");
      }
    })
  );
});

test("freshness expires one renewal interval early even when heartbeat and wall time are frozen", async () => {
  await Effect.runPromise(
    Effect.gen(function* freshness() {
      const elapsed = yield* TestClock.make();
      const scheduler = yield* TestClock.make();
      const clock = {
        ...scheduler,
        monotonicTimeNanos: elapsed.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => elapsed.monotonicTimeNanosUnsafe(),
      };
      const options = {
        pool: randomUUID(),
        owner: randomUUID(),
        ttlMs: 30_000,
        renewMs: 5000,
        drainMs: 1000,
        recover: () => Effect.void,
        probe: () => Effect.succeed(true),
      };
      const invalid = yield* Effect.flip(
        startRuntime({ ...options, ttlMs: 30_000.5 })
      );
      assert.equal(invalid._tag, "LeaseLost");
      const events: (number | string)[] = [];
      const runtime = yield* startRuntime(options).pipe(
        Effect.provideService(WriterLifetime, {
          confirmed: (remaining) => {
            events.push(remaining);
          },
          fault: () => {
            events.push("fault");
          },
        }),
        Effect.provideService(Clock.Clock, clock)
      );
      assert.equal(runtime.fresh(), true);
      yield* elapsed.adjust(5000);
      // Queue the heartbeat behind the only PostgreSQL connection. Four
      // seconds spent waiting for SQL must not extend the local deadline.
      const sql = yield* SqlClient.SqlClient;
      const occupied = yield* Deferred.make<undefined>();
      const holder = yield* Effect.forkChild(
        sql.reserve.pipe(
          Effect.andThen(Deferred.succeed(occupied, undefined)),
          Effect.andThen(Effect.never),
          Effect.scoped
        ),
        { startImmediately: true }
      );
      yield* Deferred.await(occupied);
      yield* scheduler.adjust(5000);
      yield* elapsed.adjust(4000);
      yield* Fiber.interrupt(holder);
      yield* Effect.scoped(sql.reserve);
      assert.deepEqual(events, [25_000, 21_000]);
      yield* elapsed.adjust(20_999);
      assert.equal(runtime.fresh(), true);
      yield* elapsed.adjust(1);
      assert.equal(runtime.isStopped(), false);
      assert.equal(runtime.fresh(), false);
      yield* scheduler.adjust(5000);
      assert.equal(runtime.fresh(), true);
      yield* runtime.fault;
      yield* runtime.fault;
      assert.deepEqual(events, [25_000, 21_000, 25_000, "fault"]);
      assert.equal(runtime.fresh(), false);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("managed vault requests use admission, refuse a short lease and finish a swap before drain releases it", async () => {
  await Effect.runPromise(proveManagedVault.pipe(Effect.provide(postgres)));
});

test("managed authorization refuses stale work before Access even with a paused heartbeat", async () => {
  await Effect.runPromise(proveManagedFreshness.pipe(Effect.provide(postgres)));
});

test("managed refresh requires claim and commit, and a stalled plain vault read returns an empty refusal at five seconds", async () => {
  await Effect.runPromise(
    managedReads.pipe(Effect.provide(postgres), Effect.timeout(8000))
  );
});

test("restoration refuses a blocked grant check after one second", async () => {
  await Effect.runPromise(
    restorationDeadline.pipe(Effect.provide(postgres), Effect.timeout(6500))
  );
});
