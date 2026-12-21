import { Clock, Context, Deferred, Effect, Exit, Fiber } from "effect";
import { constUndefined } from "effect/Function";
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

/** A dedicated writer process may bound its own shutdown outside Effect. */
export const WriterLifetime = Context.Reference<
  | {
      readonly confirmed: (remainingMs: number) => void;
      readonly fault: () => void;
    }
  | undefined
>("iii-effect-adapters/pool-runtime/WriterLifetime", {
  defaultValue: constUndefined,
});

export interface RuntimeOptions<E, R> {
  readonly pool: string;
  readonly owner: string;
  readonly ttlMs: number;
  readonly renewMs: number;
  readonly drainMs: number;
  /** Best-effort fenced maintenance after tracked calls finish, within drainMs. */
  readonly beforeRelease?: Effect.Effect<void, unknown>;
  /** Reserve time for a planned cut. Verify settlement after maintenance. */
  readonly confirmSettled?: Effect.Effect<void, unknown>;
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
  /** "settles" promises cancellation finishes settlement or calls fault. */
  readonly run: <A, E, R>(
    body: Effect.Effect<A, E, R>,
    interruption?: "settles"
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
const runMaintenance = <R>(work: Effect.Effect<void, unknown, R>) =>
  Effect.acquireUseRelease(Effect.forkDetach(work), Fiber.await, (fiber) =>
    Effect.sync(() => {
      fiber.interruptUnsafe();
    })
  );

const admission = Effect.gen(function* admission() {
  const exhausted = yield* Deferred.make<undefined>();
  const stopped = yield* Deferred.make<undefined>();
  const interrupted = yield* Deferred.make<undefined>();
  const interrupt = Deferred.succeed(interrupted, undefined);
  let active = 0;
  let external = 0;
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
    Effect.andThen(interrupt),
    Effect.asVoid
  );
  const end = Deferred.await(stopped);
  // A planned cut must interrupt calls without masking a subsequent fault.
  const cancelled = Effect.andThen(Deferred.await(interrupted), reject);
  const track = <A, E, R>(body: Effect.Effect<A, E, R>, settles: boolean) =>
    Effect.acquireUseRelease(
      Effect.suspend(() => {
        if (closed) {
          return reject;
        }
        active += 1;
        if (!settles) {
          external += 1;
        }
        return Effect.void;
      }),
      () => Effect.raceFirst(body, cancelled),
      () =>
        Effect.suspend(() => {
          active -= 1;
          if (!settles) {
            external -= 1;
          }
          return empty();
        })
    );
  return {
    close,
    empty: Deferred.await(exhausted),
    end,
    hasExternal: () => external > 0,
    interrupt,
    isInterrupted: () =>
      Deferred.isDoneUnsafe(stopped) || Deferred.isDoneUnsafe(interrupted),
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
    const lifetime = yield* WriterLifetime;
    let confirmed = clock.monotonicTimeNanosUnsafe();
    const token = yield* acquire(pool, owner, ttlMs);
    const freshnessNanos = BigInt(ttlMs - renewMs) * 1_000_000n;
    const report = () =>
      lifetime?.confirmed(
        Number(confirmed + freshnessNanos - clock.monotonicTimeNanosUnsafe()) /
          1_000_000
      );
    report();
    const gate = yield* admission;
    // A planned drain also stops the gate. Only a fault shortens its budget.
    const fault = Effect.suspend(() => {
      if (!gate.isStopped()) {
        lifetime?.fault();
      }
      return gate.stop;
    });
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
              report();
            })
          )
        );
      }),
      Effect.forever,
      Effect.catchCause(() => fault)
    );
    yield* Effect.forkScoped(Effect.raceFirst(beat, gate.end));
    // The heartbeat remains live through a planned drain. A lost lease or
    // deadline interrupts tracked operations. Let uncertain leases expire.
    let recovered = false;
    const drain = yield* Effect.cached(
      Effect.gen(function* drainCalls() {
        yield* gate.close;
        const { beforeRelease, confirmSettled } = options;
        // At 90 s, interrupt at 85 s, finish maintenance by 89 s and
        // reserve the last second for release. Keep short drains unchanged.
        const reserve =
          confirmSettled && beforeRelease && recovered && drainMs >= 5000
            ? Math.min(1000, Math.floor(drainMs / 25))
            : 0;
        let drained = false;
        let cut = false;
        let external = false;
        const wait = reserve
          ? gate.empty.pipe(
              Effect.timeoutOrElse({
                duration: drainMs - 5 * reserve,
                orElse: () => {
                  cut = true;
                  // Interrupting an external write cannot revoke its lease promise.
                  external = gate.hasExternal();
                  return Effect.andThen(gate.interrupt, gate.empty);
                },
              })
            )
          : gate.empty;
        const empty =
          beforeRelease && recovered
            ? wait.pipe(
                Effect.andThen(() => {
                  if (gate.isStopped()) {
                    return Effect.succeed(false);
                  }
                  drained = true;
                  const pass =
                    cut && confirmSettled
                      ? Effect.andThen(beforeRelease, confirmSettled)
                      : beforeRelease;
                  return runMaintenance(pass).pipe(
                    Effect.map(
                      (exit) => !cut || (!external && Exit.isSuccess(exit))
                    )
                  );
                })
              )
            : Effect.as(gate.empty, true);
        const graceful = yield* Effect.raceFirst(
          empty,
          Effect.as(gate.end, false)
        ).pipe(
          Effect.timeout(drainMs - reserve),
          // A forced cut needs positive confirmation of the final pass.
          Effect.orElseSucceed(() => drained && !cut)
        );
        if (graceful && !gate.isStopped()) {
          const relinquish = release(token);
          yield* reserve
            ? runMaintenance(relinquish).pipe(
                Effect.timeout(Math.min(reserve, renewMs)),
                Effect.ignore
              )
            : relinquish.pipe(Effect.timeout(renewMs), Effect.ignore);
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
        Effect.catch(() => Effect.as(fault, false))
      );
    }).pipe(Effect.provide(services));
    const runtime: StartedPoolRuntime = {
      drain,
      fault: Effect.uninterruptible(fault),
      isStopped: gate.isInterrupted,
      fresh: () =>
        !gate.isInterrupted() &&
        clock.monotonicTimeNanosUnsafe() - confirmed < freshnessNanos,
      ready,
      stopped: gate.end,
      token,
      run: (body, interruption) =>
        ready.pipe(
          Effect.flatMap((open) =>
            open ? gate.track(body, interruption === "settles") : reject
          )
        ),
    };
    return runtime;
  });
