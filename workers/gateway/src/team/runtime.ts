import { PgClient } from "@effect/sql-pg";
import { boundAccessClient } from "access/client";
import { Data, Deferred, Effect, Layer, Redacted, References } from "effect";
import type { Scope } from "effect";
import { SqlClient } from "effect/sql";
import { deliverAdminAudit } from "events/admin";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { serveEgress } from "iii-effect-adapters/pool-egress";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import type { StartedPoolRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";

import {
  accountAudit,
  journalExclusions,
  requireReadCommitted,
} from "../proxy/account-audit.ts";
import { proxyClient } from "../proxy/client.ts";
import { serveVault } from "../proxy/vault.ts";
import { makeRouter } from "../routing/router.ts";
import type { RouterOptions } from "../routing/router.ts";
import { liveHolds } from "../routing/store.ts";
import type { TeamConfig } from "./config.ts";
import { authorization } from "./dispatch.ts";
import { requireNoGrantStore } from "./grant-recovery.ts";
import { usageReporter } from "./health-file.ts";
import { boundAccessRoute } from "./identity.ts";
import { adminRoute } from "./managed-http.ts";
import { modelPolicy } from "./model-policy.ts";
import { openOutbox } from "./outbox.ts";
import { matchesInventory, serviceProbe, vaultProbe } from "./readiness.ts";
import { signIn, signInJournal } from "./sign-in.ts";
import type { DoorOptions } from "./transport.ts";
import type { Unresolved } from "./unresolved.ts";

export class TeamUnavailable extends Data.TaggedError("TeamUnavailable") {}
const unavailable = () => new TeamUnavailable();

export type Opener = (
  options: DoorOptions
) => Effect.Effect<
  Effect.Effect<never, TeamUnavailable>,
  TeamUnavailable,
  Scope.Scope
>;
export type ManagedReason =
  | "starting"
  | "access_unavailable"
  | "ledger_unavailable"
  | "draining"
  | "stopped";
export interface StatusHolder {
  probe: () => Promise<ManagedReason | undefined>;
  draining: boolean;
}
export const statusHolder = (): StatusHolder => ({
  probe: async () => await Promise.resolve("starting"),
  draining: false,
});

type Loggers = (typeof References.CurrentLoggers)["Service"];
export const stopOnFault = (
  runtime: Pick<StartedPoolRuntime, "isStopped" | "fault">,
  loggers: Loggers
) => {
  let claimed = false;
  return (phase: Unresolved) =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        const first = !claimed && !runtime.isStopped();
        claimed = true;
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
};

// The journal uses the lease pool. The router must read that same pool
// and own the generation whose active turns the vault waits for.
export const managedExclusions = (
  token: Generation,
  options: Pick<RouterOptions, "pool" | "generation">
) =>
  token.pool === options.pool && token.generation === options.generation
    ? Effect.succeed(
        requireReadCommitted.pipe(Effect.andThen(journalExclusions(options)))
      )
    : Effect.fail(unavailable());

const recover = (config: TeamConfig, token: Generation) =>
  Effect.gen(function* restoreState() {
    const sql = yield* SqlClient.SqlClient;
    const key = Redacted.value(config.credentials);
    const guard = check(token);
    const local = guard.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      privateSql
    );
    const proxy = proxyClient(config.proxySocket, key, config.slots);
    const inventory = Effect.tryPromise({
      try: async (signal) => {
        const routes = await proxy.inventory(signal);
        if (!matchesInventory(config.slots, routes, false)) {
          throw unavailable();
        }
        return routes;
      },
      catch: unavailable,
    }).pipe(Effect.timeout(10_000));
    const routerOptions = { pool: config.pool, generation: token.generation };
    const grantExclusions = yield* managedExclusions(token, routerOptions);
    yield* requireNoGrantStore;
    // accountAudit runs initializeAdminAuditInTransaction under this lease
    // before either the router or the vault can record a change.
    const audit = yield* accountAudit(token, {
      liveHolds,
      accounts: config.accounts,
      drainMs: config.drainMs,
    });
    const router = makeRouter({
      admissionCheck: requireNoGrantStore,
      grantExclusions,
      inactiveAccounts: config.inactiveAccounts,
      ...routerOptions,
      check: guard,
      key: config.routing,
      inventory,
      maxAgeMs: config.maxAgeMs,
      maxQueue: config.maxQueue,
      maxWaitMs: config.maxWaitMs,
      pinMs: config.pinMs,
    });
    yield* router.initialize;
    yield* router.recover;
    const { verify } = yield* serveVault({
      consumer: "pools",
      expectedBackend: config.expectedBackend,
      readiness: proxy.vaultReady,
      audit,
      matchesSlots: proxy.matchesSlots,
      inactiveAccounts: config.inactiveAccounts,
      key,
      accounts: config.accounts,
      serviceAccounts: config.serviceAccounts,
      socket: config.vaultSocket,
      check: local,
    });
    const egress = yield* serveEgress({
      ...config.egress,
      check: local,
      socket: config.socksSocket,
    });
    const access = boundAccessClient(config.accessPort, token);
    const restored = requireNoGrantStore.pipe(
      Effect.timeout(1000),
      Effect.andThen(vaultProbe(config.slots, proxy, router, verify)),
      Effect.orElseSucceed(() => false)
    );
    // Opening and maintenance own their commits. Only begin and finish
    // participate in the router's transactions.
    const record = yield* signInJournal(token);
    const outbox = yield* openOutbox(token);
    const owner = { stopped: (): boolean => false };
    const available = serviceProbe(restored, access, () => owner.stopped());
    const ledger = { healthy: false };
    const report = usageReporter(outbox.expiredPending, config.usageHealth);
    const tick = outbox.flush.pipe(
      Effect.andThen(report),
      Effect.andThen(outbox.certify),
      privateSql,
      Effect.matchCause({ onSuccess: () => true, onFailure: () => false }),
      Effect.flatMap((ok) => {
        ledger.healthy = ok;
        return Effect.sleep(ok ? 1000 : 5000);
      }),
      Effect.forever
    );
    const probe = Effect.suspend(() =>
      ledger.healthy ? egress.ready : Effect.succeed(false)
    );
    return {
      token,
      proxy,
      router,
      outbox,
      audit,
      record,
      restored,
      available,
      owner,
      access,
      probe,
      tick,
      ledger,
    };
  });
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

const runTeam = (
  config: TeamConfig,
  open: Opener,
  status: StatusHolder,
  loggers: Loggers
) =>
  Effect.gen(function* manageTeam() {
    const ready = yield* Deferred.make<Recovered>();
    const runtime = yield* startRuntime({
      pool: config.pool,
      owner: config.owner,
      ttlMs: config.ttlMs,
      renewMs: config.renewMs,
      drainMs: config.drainMs,
      recover: (token) =>
        recover(config, token).pipe(
          Effect.flatMap((state) => Deferred.succeed(ready, state)),
          Effect.asVoid
        ),
      probe: () =>
        Deferred.await(ready).pipe(Effect.flatMap((state) => state.probe)),
    });
    const state = yield* Deferred.await(ready);
    const { router, proxy, outbox, token, access } = state;
    state.owner.stopped = runtime.isStopped;
    yield* Effect.forkScoped(state.tick);
    // Retry delivery only. The original change is never replayed.
    yield* Effect.forkScoped(
      deliverAdminAudit(check(token)).pipe(
        privateSql,
        Effect.matchCause({ onSuccess: () => 1000, onFailure: () => 5000 }),
        Effect.flatMap((ms) => Effect.sleep(ms)),
        Effect.forever
      )
    );
    const context = yield* Effect.context<SqlClient.SqlClient>();
    const runPromise = Effect.runPromiseWith(context);
    const run = async <A, E>(
      task: Effect.Effect<A, E, SqlClient.SqlClient>,
      signal: AbortSignal
    ) =>
      await runPromise(
        runtime.run(task).pipe(
          privateSql,
          Effect.catchCause(() => Effect.fail(unavailable()))
        ),
        { signal }
      );
    const strictReady = state.available.pipe(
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
      )) && !runtime.isStopped();
    const login = signIn(
      access,
      proxy,
      async (actor, action, account, signal) =>
        await run(
          state.audit
            .isAvailable(account)
            .pipe(
              Effect.flatMap((ok) =>
                ok
                  ? state.record(actor, action).pipe(Effect.as(true))
                  : Effect.succeed(false)
              )
            ),
          signal
        )
    );
    const failed = yield* open({
      access: async (req, res) => {
        await boundAccessRoute(
          req,
          res,
          async (path, body, session, signal) => {
            const result = await run(
              Effect.result(
                Effect.tryPromise({
                  try: async (active) =>
                    await access.exchange(
                      path,
                      body,
                      session,
                      AbortSignal.any([active, signal])
                    ),
                  catch: (error) => error,
                })
              ),
              signal
            );
            if (result._tag === "Failure") {
              throw result.failure;
            }
            return result.success;
          }
        );
      },
      console: adminRoute(login, modelPolicy(access, router, run)),
      authorize: authorization({
        fault: stopOnFault(runtime, loggers),
        stopped: runtime.isStopped,
        access,
        proxy,
        router,
        run,
        readCatalog: async (principal, signal) =>
          await run(
            Effect.gen(function* discover() {
              if (!(yield* strictReady)) {
                return yield* Effect.fail(unavailable());
              }
              return yield* router.discover(principal);
            }),
            signal
          ),
        outbox,
        check: check(token),
        restored: strictReady,
        reserve: config.reserve,
      }),
      health: async (probe) => probe === "/livez" || (await canServe()),
      totalMs: config.totalMs,
    });
    // This runs outside the iii invocation, with the private client and
    // tracing disabled. The caller gets only the fixed status reason.
    status.probe = async () =>
      await admissionStatus(
        status,
        runtime,
        state.ledger,
        async () =>
          await runPromise(
            runtime.ready.pipe(
              Effect.flatMap((ok) =>
                ok ? state.restored : Effect.succeed(false)
              ),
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
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        status.draining = true;
      }).pipe(Effect.andThen(runtime.drain))
    );
    return yield* Effect.raceFirst(
      failed,
      runtime.stopped.pipe(Effect.andThen(Effect.fail(unavailable())))
    );
  });

export const managedLayer = <C extends TeamConfig>(
  read: (env: NodeJS.ProcessEnv) => C,
  opener: (config: C) => Opener,
  status: StatusHolder
) =>
  Layer.effectDiscard(
    Effect.gen(function* managed() {
      const loggers = yield* References.CurrentLoggers;
      return yield* Effect.try({
        try: () => read(process.env),
        catch: unavailable,
      }).pipe(
        Effect.flatMap((config) =>
          Effect.scoped(runTeam(config, opener(config), status, loggers)).pipe(
            Effect.provide(
              PgClient.layer({ url: config.database, connectTimeout: 5000 })
            )
          )
        ),
        privateSql,
        Effect.catchCause(() => Effect.fail(unavailable()))
      );
    })
  );
