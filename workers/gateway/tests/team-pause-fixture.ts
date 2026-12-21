import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Clock, Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { startRuntime, WriterLifetime } from "iii-effect-adapters/pool-runtime";
import type { StartedPoolRuntime } from "iii-effect-adapters/pool-runtime";

export const start = (pauseMs = 10_000) =>
  Effect.gen(function* startWriter() {
    const scheduler = yield* TestClock.make();
    const elapsed = yield* TestClock.make();
    const confirmations: number[] = [];
    const faults: string[] = [];
    const runtime: StartedPoolRuntime = yield* startRuntime({
      pool: randomUUID(),
      owner: randomUUID(),
      ttlMs: 30_000,
      renewMs: 5000,
      drainMs: 1000,
      pauseMs,
      onLeaseFault: (reason) => {
        assert.equal(runtime.isStopped(), false);
        assert.equal(confirmations.includes(-1), false);
        faults.push(reason);
      },
      recover: () => Effect.void,
      probe: () => Effect.succeed(true),
    }).pipe(
      Effect.provideService(Clock.Clock, {
        ...scheduler,
        monotonicTimeNanos: elapsed.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => elapsed.monotonicTimeNanosUnsafe(),
      }),
      Effect.provideService(WriterLifetime, {
        confirmed: (remaining) => {
          confirmations.push(remaining);
        },
        fault: () => {
          confirmations.push(-1);
        },
      })
    );
    return { runtime, scheduler, elapsed, confirmations, faults };
  });

export const occupy = Effect.gen(function* occupySingleSession() {
  const sql = yield* SqlClient.SqlClient;
  const held = yield* Deferred.make<undefined>();
  const fiber = yield* Effect.forkChild(
    sql.reserve.pipe(
      Effect.andThen(Deferred.succeed(held, undefined)),
      Effect.andThen(Effect.never),
      Effect.scoped
    )
  );
  yield* Deferred.await(held);
  return Fiber.interrupt(fiber);
});
