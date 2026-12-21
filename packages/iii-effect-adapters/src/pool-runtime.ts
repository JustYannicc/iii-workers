import { Clock, Deferred, Effect, Fiber } from "effect";
import type { SqlClient } from "effect/sql";

import {
  acquire,
  check,
  createLeaseTable,
  LeaseLost,
  release,
  renew,
} from "./generation.ts";
import type { Generation } from "./generation.ts";

export interface RuntimeOptions<E, R> {
  readonly pool: string;
  readonly owner: string;
  readonly ttlMs: number;
  readonly renewMs: number;
  readonly drainMs: number;
  /** Best-effort fenced maintenance after tracked calls finish, within drainMs. */
  readonly beforeRelease?: Effect.Effect<void, unknown>;
  /** Restore durable state and reconcile interrupted work. Never replay a send. */
  readonly recover: (token: Generation) => Effect.Effect<void, E, R>;
  /** Check dependencies, including the verified route, on every admission. */
  readonly probe: (token: Generation) => Effect.Effect<boolean, unknown, R>;
}

export interface PoolRuntime {
  readonly token: Generation;
  readonly ready: Effect.Effect<boolean>;
  readonly stopped: Effect.Effect<void>;
  readonly drain: Effect.Effect<void>;
  readonly run: <A, E, R>(
    body: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | LeaseLost, R>;
}

export interface StartedPoolRuntime extends PoolRuntime {
  /** Stop before uncertain work leaves run, so even a waiting drain skips release. */
  readonly fault: Effect.Effect<void>;
  /** A planned drain closes admission before it stops the runtime. */
  readonly isStopped: () => boolean;
  /** Conservative local bound for synchronous output. It cannot authorize work. */
  readonly fresh: () => boolean;
}

const reject = Effect.fail(new LeaseLost());

// Wait for completion, never for a stalled hook's cancellation cleanup.
// The hook must fence its writes even if interrupted during a commit.
const runMaintenance = (work: Effect.Effect<void, unknown>) =>
  Effect.acquireUseRelease(Effect.forkDetach(work), Fiber.await, (fiber) =>
    Effect.sync(() => {
      fiber.interruptUnsafe();
    })
  );

const admission = Effect.gen(function* admission() {
  const exhausted = yield* Deferred.make<undefined>();
  const stopped = yield* Deferred.make<undefined>();
  let active = 0;
  let closed = false;
  const empty = () =>
    closed && active === 0
      ? Deferred.succeed(exhausted, undefined)
      : Effect.void;
  const close = Effect.suspend(() => {
    closed = true;
    return empty();
  });
  const stop = Effect.andThen(close, Deferred.succeed(stopped, undefined)).pipe(
    Effect.asVoid
  );
  const end = Deferred.await(stopped);
  const track = <A, E, R>(body: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.suspend(() => {
        if (closed) {
          return reject;
        }
        active += 1;
        return Effect.void;
      }),
      () => Effect.raceFirst(body, Effect.andThen(end, reject)),
      () =>
        Effect.suspend(() => {
          active -= 1;
          return empty();
        })
    );
  return {
    close,
    empty: Deferred.await(exhausted),
    end,
    isClosed: () => closed,
    isStopped: () => Deferred.isDoneUnsafe(stopped),
    stop,
    track,
  };
});

/** One acquisition per scope. Losing ownership permanently closes this instance. */
export const startRuntime = <E, R>(options: RuntimeOptions<E, R>) =>
  Effect.gen(function* start() {
    const { pool, owner, ttlMs, renewMs, drainMs } = options;
    if (
      ![renewMs, drainMs].every(
        (n) => Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647
      ) ||
      renewMs * 3 > ttlMs
    ) {
      return yield* reject;
    }
    const services = yield* Effect.context<R | SqlClient.SqlClient>();
    yield* createLeaseTable;
    // Measure from before the database call so a delayed reply cannot
    // extend the lease. Leave one heartbeat interval for scheduling delay.
    const clock = yield* Clock.Clock;
    let confirmed = clock.monotonicTimeNanosUnsafe();
    const token = yield* acquire(pool, owner, ttlMs);
    const freshnessNanos = BigInt(ttlMs - renewMs) * 1_000_000n;
    const gate = yield* admission;
    const beat = Effect.sleep(renewMs).pipe(
      Effect.andThen(() => {
        if (gate.isStopped()) {
          return reject;
        }
        const started = clock.monotonicTimeNanosUnsafe();
        return renew(token, ttlMs).pipe(
          Effect.timeout(renewMs),
          Effect.tap(() =>
            Effect.sync(() => {
              confirmed = started;
            })
          )
        );
      }),
      Effect.forever,
      Effect.catchCause(() => gate.stop)
    );
    yield* Effect.forkScoped(Effect.raceFirst(beat, gate.end));
    // The heartbeat remains live through a planned drain. A lost lease or
    // deadline interrupts tracked operations. Let uncertain leases expire.
    let recovered = false;
    const drain = yield* Effect.cached(
      Effect.gen(function* drainCalls() {
        yield* gate.close;
        const { beforeRelease } = options;
        let drained = false;
        const empty =
          beforeRelease && recovered
            ? gate.empty.pipe(
                Effect.andThen(() => {
                  if (gate.isStopped()) {
                    return Effect.succeed(false);
                  }
                  drained = true;
                  return Effect.as(runMaintenance(beforeRelease), true);
                })
              )
            : Effect.as(gate.empty, true);
        const graceful = yield* Effect.raceFirst(
          empty,
          Effect.as(gate.end, false)
        ).pipe(
          Effect.timeout(drainMs),
          // Only a timeout after the last tracked call permits release.
          Effect.orElseSucceed(() => drained)
        );
        if (graceful && !gate.isStopped()) {
          yield* release(token).pipe(Effect.timeout(renewMs), Effect.ignore);
        }
        yield* gate.stop;
      }).pipe(Effect.provide(services), Effect.uninterruptible)
    );
    yield* Effect.addFinalizer(() => drain);

    yield* Effect.raceFirst(
      Effect.suspend(() => options.recover(token)).pipe(
        Effect.andThen(check(token))
      ),
      Effect.andThen(gate.end, reject)
    ).pipe(Effect.onError(() => drain));
    recovered = true;
    const ready = Effect.gen(function* isReady() {
      if (gate.isClosed()) {
        return false;
      }
      const healthy = yield* options.probe(token).pipe(
        Effect.timeout(renewMs),
        Effect.orElseSucceed(() => false)
      );
      if (!healthy || gate.isClosed()) {
        return false;
      }
      return yield* check(token).pipe(
        Effect.timeout(renewMs),
        Effect.map(() => !gate.isClosed()),
        Effect.catch(() => Effect.as(gate.stop, false))
      );
    }).pipe(Effect.provide(services));
    const runtime: StartedPoolRuntime = {
      drain,
      fault: Effect.uninterruptible(gate.stop),
      isStopped: gate.isStopped,
      fresh: () =>
        !gate.isStopped() &&
        clock.monotonicTimeNanosUnsafe() - confirmed < freshnessNanos,
      ready,
      stopped: gate.end,
      token,
      run: (body) =>
        ready.pipe(
          Effect.flatMap((open) => (open ? gate.track(body) : reject))
        ),
    };
    return runtime;
  });
