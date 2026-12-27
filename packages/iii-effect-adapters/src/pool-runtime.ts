import { Cause, Clock, Context, Deferred, Effect, Exit, Fiber } from "effect";
import { constUndefined } from "effect/Function";
import { SqlClient } from "effect/sql";

import {
  acquire,
  check,
  createLeaseTable,
  LeaseLost,
  release,
  takeOver,
} from "./generation.ts";
import type { Generation } from "./generation.ts";
import { confirmation } from "./pool-confirmation.ts";
import type { LeaseFault } from "./pool-confirmation.ts";
import { leaseStartup } from "./writer-lease.ts";

export type { LeaseFault } from "./pool-confirmation.ts";
export { WriterLeaseUnavailable } from "./writer-lease.ts";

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

/**
 * Told which check refused a `run`, for a caller that provides it: `closed`,
 * `busy`, `lease`, `readiness` or `slow_check`. The runtime's `probe` can name
 * its own check before that, so the first word is the closest one.
 */
export const RefusedBy = Context.Reference<
  ((check: string) => void) | undefined
>("iii-effect-adapters/pool-runtime/RefusedBy", {
  defaultValue: constUndefined,
});

/** Names the check that refuses, for whoever asked to know. */
export const refusing = (word: string) =>
  RefusedBy.pipe(
    Effect.tap((refused) =>
      Effect.sync(() => {
        refused?.(word);
      })
    ),
    Effect.asVoid
  );

export interface RuntimeOptions<E, R> {
  readonly pool: string;
  readonly owner: string;
  /** A supervised successor may only replace this exact expired lease. */
  readonly previous?:
    | Pick<Generation, "owner" | "generation">
    | null
    | undefined;
  readonly ttlMs: number;
  readonly renewMs: number;
  readonly drainMs: number;
  readonly pauseMs?: number | undefined;
  readonly heartbeat?: SqlClient.SqlClient | undefined;
  /** Withdraw observations when confirmation is suspended. */
  readonly onPause?: (() => void) | undefined;
  /** Report the first terminal lease fault synchronously before shutdown. */
  readonly onLeaseFault?: ((cause: LeaseFault) => void) | undefined;
  /**
   * Finish work that needs an open gate before a planned drain closes it.
   * Spends the drain's own time, so it must bound itself well below drainMs.
   */
  readonly beforeClose?: Effect.Effect<void>;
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
  /**
   * `ready` for a status answer alone. It reads the lease without a lock, so it
   * never waits for a commit, and it may not let anything through.
   */
  readonly look: Effect.Effect<boolean>;
  /** A planned drain closes admission before it stops the runtime. */
  readonly isStopped: () => boolean;
  /** Conservative local bound for synchronous output. It cannot authorize work. */
  readonly fresh: () => boolean;
  readonly waitForConfirmation?: Effect.Effect<boolean>;
  readonly waitForNextConfirmation?: Effect.Effect<boolean>;
  readonly confirmation?: BigInt64Array<SharedArrayBuffer>;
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

// The managed listener accepts 512 connections. Leave another 512 slots for
// vault operations and internal work, with no overflow queue during a pause.
const maxTracked = 1024;
const admission = (limit: number) =>
  Effect.gen(function* openAdmission() {
    const exhausted = yield* Deferred.make<undefined>();
    const stopped = yield* Deferred.make<undefined>();
    const interrupted = yield* Deferred.make<undefined>();
    const interrupt = Deferred.succeed(interrupted, undefined);
    let active = 0;
    let external = 0;
    let closed = false;
    const signalEmpty = () => {
      if (closed && active === 0) {
        Deferred.doneUnsafe(exhausted, Effect.undefined);
      }
    };
    const close = () => {
      closed = true;
      signalEmpty();
    };
    // No yield between the first-fault notification and closing the gate.
    const stop = (notify?: () => void) =>
      Effect.sync(() => {
        if (Deferred.isDoneUnsafe(stopped)) {
          return;
        }
        try {
          notify?.();
        } finally {
          close();
          Deferred.doneUnsafe(stopped, Effect.undefined);
          Deferred.doneUnsafe(interrupted, Effect.undefined);
        }
      });
    const end = Deferred.await(stopped);
    // A planned cut must interrupt calls without masking a subsequent fault.
    const cancelled = Effect.andThen(Deferred.await(interrupted), reject);
    const track = <A, E, R>(body: Effect.Effect<A, E, R>, settles: boolean) =>
      Effect.acquireUseRelease(
        RefusedBy.pipe(
          Effect.flatMap((refused) => {
            if (closed || active >= limit) {
              refused?.(closed ? "closed" : "busy");
              return reject;
            }
            active += 1;
            if (!settles) {
              external += 1;
            }
            return Effect.void;
          })
        ),
        () => Effect.raceFirst(body, cancelled),
        () =>
          Effect.sync(() => {
            active -= 1;
            if (!settles) {
              external -= 1;
            }
            signalEmpty();
          })
      );
    return {
      close: Effect.sync(close),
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
      ![ttlMs, renewMs, drainMs].every(
        (n) => Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647
      ) ||
      !pool.trim() ||
      !owner.trim() ||
      renewMs * 3 > ttlMs ||
      (options.pauseMs !== undefined &&
        options.pauseMs !== 0 &&
        (options.pauseMs !== 10_000 || ttlMs !== 30_000 || renewMs !== 5000))
    ) {
      options.onLeaseFault?.("writer_defect");
      return yield* reject;
    }
    const services = yield* Effect.context<R | SqlClient.SqlClient>();
    const previous = options.previous ?? undefined;
    if (previous === undefined) {
      yield* createLeaseTable.pipe(leaseStartup("create_lease_table"));
    }
    // Measure from before the database call so a delayed reply cannot
    // extend the lease. Leave one heartbeat interval for scheduling delay.
    const clock = yield* Clock.Clock;
    const lifetime = yield* WriterLifetime;
    const started = clock.monotonicTimeNanosUnsafe();
    const take = (
      previous === undefined
        ? acquire(pool, owner, ttlMs)
        : takeOver({ ...previous, pool }, owner, ttlMs)
    ).pipe(leaseStartup("acquire"));
    const acquired = yield* options.heartbeat && options.pauseMs === 10_000
      ? Effect.provideService(take, SqlClient.SqlClient, options.heartbeat)
      : take;
    const gate = yield* admission(
      options.pauseMs === 10_000 ? maxTracked : Infinity
    );
    const fault = (reason?: LeaseFault) =>
      gate
        .stop(() => {
          try {
            if (reason) {
              options.onLeaseFault?.(reason);
            }
          } finally {
            lifetime?.fault();
          }
        })
        .pipe(Effect.uninterruptible);
    const proof = confirmation({
      acquired,
      started,
      clock,
      renewMs,
      ttlMs,
      pauseMs: options.pauseMs ?? 0,
      heartbeat: options.heartbeat,
      fault,
      stopped: gate.isStopped,
      end: gate.end,
      onPause: options.onPause,
      report: (ms) => lifetime?.confirmed(ms),
    });
    const { token } = proof;
    yield* Effect.forkScoped(
      Effect.raceFirst(proof.beat, gate.end).pipe(
        Effect.ensuring(Effect.sync(proof.close))
      )
    );
    const blocked = () =>
      gate.isClosed() ||
      (options.pauseMs !== undefined && options.pauseMs > 0 && !proof.fresh());
    // The heartbeat remains live through a planned drain. A lost lease or
    // deadline interrupts tracked operations. Let uncertain leases expire.
    let recovered = false;
    const drain = yield* Effect.cached(
      Effect.gen(function* drainCalls() {
        const { beforeClose, beforeRelease, confirmSettled } = options;
        const late =
          beforeClose !== undefined && recovered && !gate.isStopped();
        if (!late) {
          yield* gate.close;
        }
        // One clock for both: a late close never moves the cut or the release.
        const idle = late
          ? beforeClose.pipe(
              Effect.ensuring(gate.close),
              Effect.ignoreCause,
              Effect.andThen(gate.empty)
            )
          : gate.empty;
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
          ? idle.pipe(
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
          : idle;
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
            : Effect.as(idle, true);
        const graceful = yield* Effect.raceFirst(
          empty,
          Effect.as(gate.end, false)
        ).pipe(
          Effect.timeout(drainMs - reserve),
          // A forced cut needs positive confirmation of the final pass.
          Effect.orElseSucceed(() => drained && !cut)
        );
        if (
          graceful &&
          !gate.isStopped() &&
          (options.pauseMs !== 10_000 || proof.fresh())
        ) {
          // Retire the proof while the exact owner and generation are locked.
          // Other sessions can see expiry before this client receives COMMIT.
          // Keep the fault latch open until the outcome is known.
          const sql = yield* SqlClient.SqlClient;
          const relinquish = sql.withTransaction(
            release(token).pipe(
              Effect.tapError((error) =>
                recovered && error instanceof LeaseLost
                  ? fault("lease_lost")
                  : Effect.void
              ),
              Effect.andThen(() => (gate.isStopped() ? reject : proof.retire))
            )
          );
          const committed = yield* runMaintenance(relinquish).pipe(
            Effect.timeout(reserve ? Math.min(reserve, renewMs) : renewMs),
            Effect.map(Exit.isSuccess),
            Effect.orElseSucceed(() => false)
          );
          if (recovered && !committed) {
            yield* fault("release_unconfirmed");
          }
        }
        yield* gate.stop();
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
    const held = () => (gate.isClosed() ? "closed" : "lease");
    const readyBy = (lease: typeof proof.ready) =>
      Effect.gen(function* isReady() {
        const refused = yield* RefusedBy;
        if (blocked()) {
          refused?.(held());
          return false;
        }
        const healthy = yield* options.probe(token).pipe(
          Effect.timeout(renewMs),
          Effect.tapError((failure) =>
            Effect.sync(() => {
              if (Cause.isTimeoutError(failure)) {
                refused?.("slow_check");
              }
            })
          ),
          Effect.orElseSucceed(() => false)
        );
        if (!healthy || blocked()) {
          refused?.(healthy ? held() : "readiness");
          return false;
        }
        const confirmed = (yield* lease) && !blocked();
        if (!confirmed) {
          refused?.(held());
        }
        return confirmed;
      }).pipe(Effect.provide(services));
    const ready = readyBy(proof.ready);
    const runtime: StartedPoolRuntime = {
      drain,
      fault: fault(),
      isStopped: gate.isInterrupted,
      fresh: () => !gate.isInterrupted() && proof.fresh(),
      ...(proof.shared && {
        confirmation: proof.shared,
        waitForConfirmation: proof.wait,
        waitForNextConfirmation: proof.next,
      }),
      look: readyBy(proof.look),
      ready,
      stopped: gate.end,
      token,
      run: (body, interruption) =>
        ready.pipe(
          Effect.flatMap((open) =>
            open && !blocked()
              ? gate.track(body, interruption === "settles")
              : reject
          )
        ),
    };
    return runtime;
  });
