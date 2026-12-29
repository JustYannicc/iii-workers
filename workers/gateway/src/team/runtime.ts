import { finished } from "node:stream/promises";

import { Cause, Context, Deferred, Effect, Layer, References } from "effect";
import type { Scope } from "effect";
import { SqlClient } from "effect/sql";
import { check, LeaseLost } from "iii-effect-adapters/generation";
import {
  startRuntime,
  WriterLeaseUnavailable,
} from "iii-effect-adapters/pool-runtime";
import type { StartedPoolRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";
import { handoverRoute } from "managed-contract/routes";

import { queueShare } from "../queue-share.ts";
import { changeCount } from "../routing/shared-read.ts";
import { observeClaudeFallback } from "./claude-observation.ts";
import type { ManagedStartupReporter } from "./config-error.ts";
import type { TeamConfig } from "./config.ts";
import { controlGate } from "./control-gate.ts";
import { draining } from "./dispatch-attempt.ts";
import { authorization } from "./dispatch.ts";
import { GrantsUnavailable } from "./grant-recovery.ts";
import { idleProbe } from "./idle-probe.ts";
import { controlRoutes } from "./managed-control.ts";
import { recover, TeamUnavailable } from "./managed-recovery.ts";
import { startService } from "./managed-service.ts";
import type { PoolService } from "./managed-service.ts";
import { notOnlyBusy } from "./only-busy.ts";
import type { NotOnlyBusy } from "./only-busy.ts";
import { ownRefusals } from "./own-refusals.ts";
import type { OwnRefusals } from "./own-refusals.ts";
import { serviceProbe } from "./readiness.ts";
import { fieldRefusals } from "./request-fields.ts";
import { toolGate } from "./tool-gate.ts";
import type { DoorOptions } from "./transport.ts";
import type { Unresolved } from "./unresolved.ts";
import { UsageStorageMismatch } from "./usage-storage.ts";
import { reportTakeover } from "./usage-takeover.ts";
import { writerDatabase } from "./writer-database.ts";
import { WriterSignals } from "./writer-signals.ts";
import type {
  OpenSignals,
  WriterFault,
  WriterRecorder,
} from "./writer-signals.ts";

export { managedExclusions, TeamUnavailable } from "./managed-recovery.ts";

export const runtimeStartupCode = (
  error: Error | undefined,
  firstFault: WriterFault | undefined,
  recoveryStarted: boolean
): 70 | 74 | 75 | 76 | undefined => {
  // Ownership can be lost inside recovery or on its final lease check.
  if (error instanceof LeaseLost) {
    return firstFault === "writer_defect" ? 70 : 74;
  }
  if (!recoveryStarted) {
    return undefined;
  }
  return error instanceof UsageStorageMismatch ||
    (error instanceof GrantsUnavailable && error.reason === "layout")
    ? 75
    : 76;
};

const unavailable = () => new TeamUnavailable();

// What a sign-in or an administrator change in progress gets of the drain.
const controlMs = (drainMs: number) => Math.min(5000, Math.floor(drainMs / 5));

// The managed model listener serves no identity or console operations.
export const notFound: DoorOptions["access"] = async (_req, res) => {
  res.writeHead(404, { "cache-control": "no-store", connection: "close" });
  res.end();
  await finished(res, { cleanup: true });
};

// A reserved path describes framing. It does not enable a control handler.
export const closedControl: DoorOptions["access"] = async (req, res) => {
  const row = req.method === "POST" ? handoverRoute(req.url) : undefined;
  if (row) {
    // Reject Sec-Fetch-Site on every handover POST. The Gateway
    // applies its own browser policy before relaying inference requests.
    const length = req.headers["content-length"];
    if (req.headers["sec-fetch-site"] !== undefined || length === undefined) {
      res.writeHead(400);
      res.end();
      return;
    }
    if (Number(length) > row.maxBodyBytes) {
      res.writeHead(413);
      res.end();
      return;
    }
  }
  await notFound(req, res);
};

export type Opener = (
  options: DoorOptions,
  writer?: { readonly generation: number; readonly status: StatusHolder }
) => Effect.Effect<
  Effect.Effect<never, TeamUnavailable>,
  TeamUnavailable,
  Scope.Scope
>;
export type ManagedReason =
  | "starting"
  | "access_unavailable"
  | "ledger_unavailable"
  | "busy"
  | "draining"
  | "stopped";
export interface StatusHolder {
  probe: () => Promise<ManagedReason | undefined>;
  /** Why a check that takes too long has another cause than the load, if it has. */
  notOnlyBusy?: () => NotOnlyBusy;
  draining: boolean;
  restartTracking?: boolean;
  claudeFallbackObserved?: true;
  fieldRefusals?: ReturnType<typeof fieldRefusals>;
  /** Only how many. Whose they were is in the operator's private report. */
  ownRefusals?: Pick<OwnRefusals, "total">;
}
export const statusHolder = (): StatusHolder => ({
  probe: async () => await Promise.resolve("starting"),
  draining: false,
  fieldRefusals: fieldRefusals(),
});

type Loggers = (typeof References.CurrentLoggers)["Service"];

export const stopOnFault =
  (
    runtime: Pick<StartedPoolRuntime, "isStopped" | "fault">,
    loggers: Loggers,
    signals?: WriterRecorder
  ) =>
  (phase: Unresolved) =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        // Latch before fault closes the gate. The watchdog can stop the
        // process while another fiber is still unwinding.
        // isStopped also covers a planned cut. Its interrupted settlement
        // can still fail, independently of the request to stop.
        const first = signals?.fault(phase) ?? !runtime.isStopped();
        return runtime.fault.pipe(
          Effect.andThen(
            first
              ? Effect.logError(phase).pipe(
                  Effect.provideService(References.CurrentLogAnnotations, {}),
                  Effect.provideService(References.CurrentLogSpans, []),
                  Effect.provideService(References.CurrentLoggers, loggers)
                )
              : Effect.void
          )
        );
      })
    );

type Recovered = Effect.Success<ReturnType<typeof recover>>;

export const admissionStatus = async (
  status: StatusHolder,
  runtime: Pick<StartedPoolRuntime, "isStopped">,
  ledger: { healthy: boolean },
  ready: () => Promise<boolean>,
  access: () => Promise<boolean>
): Promise<ManagedReason | undefined> => {
  const stopped = (): ManagedReason | undefined => {
    if (runtime.isStopped()) {
      return "stopped";
    }
    if (status.draining) {
      return "draining";
    }
    return ledger.healthy ? undefined : "ledger_unavailable";
  };
  const before = stopped();
  if (before) {
    return before;
  }
  if (!(await ready())) {
    return stopped() ?? "starting";
  }
  const after = stopped();
  if (after) {
    return after;
  }
  const available = await access();
  return stopped() ?? (available ? undefined : "access_unavailable");
};

export const runTeam = (
  config: TeamConfig,
  open: Opener,
  status: StatusHolder,
  loggers: Loggers,
  service?: PoolService,
  heartbeat?: SqlClient.SqlClient,
  reportRefusal?: ManagedStartupReporter
) =>
  Effect.gen(function* manageTeam() {
    const signals = yield* WriterSignals;
    const ready = yield* Deferred.make<Recovered>();
    const uploads = toolGate();
    const controls = controlGate();
    const changes = changeCount();
    let recoveryStarted = false;
    let initialFault: WriterFault | undefined;
    const runtime = yield* startRuntime({
      pool: config.pool,
      owner: config.owner,
      previous: config.previous,
      ttlMs: config.ttlMs,
      renewMs: config.renewMs,
      pauseMs: config.pauseMs,
      onPause: () => {
        changes.add();
        signals?.invalidateAvailability?.();
      },
      onLeaseFault: (cause) => {
        // A previous release must still read both v1 snapshots on rollback.
        // An uncertain release is terminal and never qualifies for restart.
        const code = cause === "release_unconfirmed" ? "writer_defect" : cause;
        if (!recoveryStarted) {
          initialFault ??= code;
        }
        signals?.fault(code);
      },
      heartbeat,
      drainMs: config.drainMs,
      confirmSettled: Deferred.await(ready).pipe(
        Effect.flatMap((state) => state.outbox.confirmSettled)
      ),
      beforeClose: controls.empty.pipe(
        Effect.timeout(controlMs(config.drainMs)),
        Effect.ignore
      ),
      beforeRelease: Deferred.await(ready).pipe(
        Effect.flatMap((state) =>
          uploads.empty.pipe(Effect.andThen(state.drain))
        )
      ),
      recover: (token) => {
        recoveryStarted = true;
        signals?.generation(token.generation);
        return reportTakeover(token, loggers, config.renewMs).pipe(
          Effect.andThen(
            recover(config, token, loggers, reportRefusal, changes)
          ),
          Effect.flatMap((state) => Deferred.succeed(ready, state)),
          Effect.asVoid
        );
      },
      probe: () =>
        Deferred.await(ready).pipe(Effect.flatMap((state) => state.probe)),
    }).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          const code = runtimeStartupCode(
            failure instanceof Error ? failure : undefined,
            initialFault,
            recoveryStarted
          );
          if (code !== undefined) {
            reportRefusal?.(code);
          }
        })
      )
    );
    const state = yield* Deferred.await(ready);
    const { router, proxy, outbox, token, access } = state;
    status.restartTracking = outbox.restartTracking;
    const serving = () =>
      !runtime.isStopped() &&
      !status.draining &&
      (config.pauseMs !== 10_000 || runtime.fresh());
    const stopping = () => status.draining;
    const { restored, available, disconnect } = yield* state.activate(
      runtime,
      stopping
    );
    yield* Effect.forkScoped(state.tick);
    yield* Effect.forkScoped(state.weekTick);
    yield* Effect.forkScoped(
      idleProbe(runtime, state.inventory, stopping, state.ledger, loggers)
    );
    const stopService = service
      ? yield* startService(service, runtime, config)
      : undefined;
    const context = yield* Effect.context<SqlClient.SqlClient>();
    const runPromise = Effect.runPromiseWith(context);
    const run = async <A, E>(
      task: Effect.Effect<A, E, SqlClient.SqlClient>,
      signal: AbortSignal,
      interruption?: "settles"
    ) =>
      await runPromise(
        runtime.run(task, interruption).pipe(
          privateSql,
          Effect.catchCause(() => Effect.fail(unavailable()))
        ),
        { signal }
      );
    const strictReady = available.pipe(
      Effect.provide(context),
      privateSql,
      Effect.orElseSucceed(() => false)
    );
    // A request asks Access about its key each time, over the same handshake.
    // The accounts' answer may be shared. The lease, the ledger and the line are
    // looked at each time, so what fails there is still known to be unsent.
    const accountsReady = restored.pipe(
      Effect.flatMap((ok) => (ok ? runtime.ready : Effect.succeed(false))),
      Effect.provide(context),
      privateSql,
      Effect.orElseSucceed(() => false)
    );
    const canServe = async () =>
      (await runPromise(
        runtime.ready.pipe(
          Effect.flatMap((ok) => (ok ? strictReady : Effect.succeed(false))),
          privateSql
        )
      )) && serving();
    const control = controlRoutes({
      disconnect,
      access,
      tools: config.tools
        ? yield* uploads.bind(
            runtime,
            () => state.ledger.healthy && !status.draining,
            access,
            outbox.tools
          )
        : undefined,
      router,
      proxy,
      slots: config.slots,
      run,
      token,
      serving,
      loggers,
    });
    const wait = runtime.waitForConfirmation;
    const next = runtime.waitForNextConfirmation;
    status.fieldRefusals = fieldRefusals();
    const refusals = ownRefusals();
    status.ownRefusals = refusals;
    signals?.ownRefusals?.(refusals.rows);
    const options: DoorOptions = {
      onFieldRefusal: status.fieldRefusals.record,
      share: queueShare(config.maxQueue, refusals.record),
      onRefusedBefore: refusals.record,
      access: controls.count(control.access),
      console: controls.count(control.console),
      refusal: () => (status.draining ? draining : undefined),
      authorize: authorization({
        fault: stopOnFault(runtime, loggers, signals),
        stopped: runtime.isStopped,
        draining: () => status.draining,
        fresh: runtime.fresh,
        ...(wait &&
          next && {
            waitForNextConfirmation: async (signal: AbortSignal) =>
              await runPromise(next, { signal }).catch(() => false),
            waitForConfirmation: async (signal: AbortSignal) =>
              await runPromise(wait, { signal }).catch(() => false),
          }),
        access,
        proxy: observeClaudeFallback(proxy, status),
        router,
        // Dispatch waits for its watched settlement even on interruption.
        run: async (task, signal) => await run(task, signal, "settles"),
        outbox,
        ownRefusal: refusals.record,
        asked: state.progress.asked,
        check: check(token),
        restored: accountsReady,
        reserve: config.reserve,
      }),
      health: async (probe) => probe === "/livez" || (await canServe()),
      totalMs: config.totalMs,
    };
    const failed = yield* open(options, {
      generation: token.generation,
      status,
    });
    // This runs outside the iii invocation, with the private client and
    // tracing disabled. The caller gets only the fixed status reason.
    status.notOnlyBusy = () =>
      notOnlyBusy(runtime, state.ledger, state.progress);
    status.probe = async () => {
      const found = await admissionStatus(
        status,
        runtime,
        state.ledger,
        // Only a status. Every request asks `runtime.ready` for itself.
        async () =>
          await runPromise(
            runtime.look.pipe(
              Effect.flatMap((ok) => (ok ? restored : Effect.succeed(false))),
              privateSql
            )
          ),
        async () =>
          await runPromise(
            serviceProbe(Effect.succeed(true), access, runtime.isStopped).pipe(
              privateSql
            )
          )
      );
      const reason = found ?? (serving() ? undefined : "starting");
      state.report.finished(reason);
      return reason;
    };
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        status.draining = true;
        changes.add();
        stopService?.();
      }).pipe(Effect.andThen(outbox.beginDrain), Effect.andThen(runtime.drain))
    );
    return yield* Effect.raceFirst(
      failed,
      runtime.stopped.pipe(Effect.andThen(Effect.fail(unavailable())))
    );
  });

export const managedLayer = <C extends TeamConfig>(
  read: (env: NodeJS.ProcessEnv) => C,
  opener: (config: C) => Opener,
  status: StatusHolder,
  service?: PoolService,
  observe?: OpenSignals,
  reportRefusal?: ManagedStartupReporter
) =>
  Layer.effectDiscard(
    Effect.gen(function* managed() {
      const loggers = yield* References.CurrentLoggers;
      return yield* Effect.try({
        try: () => read(process.env),
        catch: unavailable,
      }).pipe(
        Effect.flatMap((config) =>
          Effect.scoped(
            Effect.gen(function* ownWriter() {
              // Waiters for a new lease proof must not occupy the heartbeat's slot.
              const heartbeat =
                config.pauseMs === 10_000
                  ? Context.get(
                      yield* Layer.build(writerDatabase(config.database, true)),
                      SqlClient.SqlClient
                    )
                  : undefined;
              return yield* runTeam(
                config,
                opener(config),
                status,
                loggers,
                service,
                heartbeat,
                reportRefusal
              );
            }).pipe(
              Effect.scoped,
              Effect.provide(writerDatabase(config.database)),
              Effect.provideServiceEffect(
                WriterSignals,
                observe
                  ? observe(config.operatorHealth)
                  : Effect.succeed(undefined)
              )
            )
          )
        ),
        privateSql,
        Effect.catchCause((cause) => {
          const [only] = cause.reasons;
          return Effect.fail(
            cause.reasons.length === 1 &&
              only !== undefined &&
              Cause.isFailReason(only) &&
              only.error instanceof WriterLeaseUnavailable
              ? only.error
              : unavailable()
          );
        })
      );
    })
  );
