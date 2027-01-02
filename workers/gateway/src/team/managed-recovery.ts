import { boundAccessClient } from "access/client";
import { Cause, Data, Effect, Redacted, References, Semaphore } from "effect";
import { SqlClient } from "effect/sql";
import {
  check,
  current as leaseCurrent,
  completedPauses,
  heldFor,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import {
  EgressUnavailable,
  serveEgress,
} from "iii-effect-adapters/pool-egress";
import { refusing } from "iii-effect-adapters/pool-runtime";
import type { StartedPoolRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";
import { answering, ask, both } from "iii-effect-adapters/questions";
import type { Route } from "pool-routing";

import {
  accountAudit,
  journalExclusions,
  readCommitted,
  requireReadCommitted,
  unresolvedAccounts,
} from "../proxy/account-audit.ts";
import { accountsOut } from "../proxy/accounts-out.ts";
import { answers } from "../proxy/answers.ts";
import {
  isBlockedBeforeSend,
  proxyClient,
  refusalHeader,
} from "../proxy/client.ts";
import { leftOut } from "../proxy/left-out.ts";
import { refreshCommits } from "../proxy/refresh-recovery.ts";
import { renewalTroubles } from "../proxy/renewal-trouble.ts";
import { usagePages } from "../proxy/usage-pages.ts";
import { usageCheck } from "../proxy/usage-shape.ts";
import { StoreAway } from "../proxy/vault-probes.ts";
import { serveVault } from "../proxy/vault.ts";
import { learnCosts } from "../routing/costs.ts";
import { liveHolds } from "../routing/drain.ts";
import { anyExclusion, union } from "../routing/exclusions.ts";
import { makeRouter, RoutingError } from "../routing/router.ts";
import type { RouterOptions } from "../routing/router.ts";
import { changeCount, shareRead } from "../routing/shared-read.ts";
import type { ChangeCount } from "../routing/shared-read.ts";
import { assessInventory, recordInventoryTime } from "./availability-worker.ts";
import type { ManagedStartupReporter } from "./config-error.ts";
import type { TeamConfig } from "./config.ts";
import { activeDispatches, inventoryDeadlineMs } from "./dispatch-attempt.ts";
import { wireGrants } from "./grant-wiring.ts";
import type { GrantWiring } from "./grant-wiring.ts";
import { usageReporter } from "./health-file.ts";
import { inventorySkipped, ScheduledProbe } from "./idle-probe.ts";
import { adminJournal } from "./managed-admin-audit.ts";
import { nextPass } from "./next-pass.ts";
import { writerProgress } from "./only-busy.ts";
import { openOutbox } from "./outbox.ts";
import { outsideReport } from "./outside-report.ts";
import { matchesInventory, serviceProbe, vaultProbe } from "./readiness.ts";
import { reportedRenewals } from "./renewal-holds.ts";
import { UsageStorageMismatch } from "./usage-storage.ts";
import { usageTrouble } from "./usage-trouble.ts";
import type { UsageTrouble } from "./usage-trouble.ts";
import { WriterSignals } from "./writer-signals.ts";
import type { WriterCondition } from "./writer-signals.ts";

const trackingRefusals = {
  gateway_usage_progress: "tracking_refused_progress",
  gateway_usage_ranges: "tracking_refused_ranges",
  gateway_usage_admissions: "tracking_refused_admissions",
  ledger_usage_losses: "tracking_refused_losses",
} as const satisfies Record<UsageStorageMismatch["table"], WriterCondition>;

export class TeamUnavailable extends Data.TaggedError("TeamUnavailable") {}
const unavailable = () => new TeamUnavailable();

// The journal uses the lease pool. The router must read that same pool
// and own the generation whose active turns the vault waits for. With a
// grant store, Watch's feed joins it: either one failing refuses routing.
export const managedExclusions = (
  token: Generation,
  options: Pick<RouterOptions, "pool" | "generation">,
  grants?: GrantWiring["feed"]
) =>
  token.pool === options.pool && token.generation === options.generation
    ? Effect.succeed(
        requireReadCommitted.pipe(
          Effect.andThen(
            grants === undefined
              ? journalExclusions(options)
              : anyExclusion(journalExclusions(options), grants)
          )
        )
      )
    : Effect.fail(unavailable());

// What an admission and a last check ask behind the route state's lock, in one round
// trip: the journal, and the grant store or that there is none. A store that must not be
// there is looked for first, one that is there comes last.
const managedQuestions = (
  token: Generation,
  options: Pick<RouterOptions, "pool" | "generation">,
  grants: GrantWiring
) => {
  const journal = answering(
    both(readCommitted, unresolvedAccounts(options)),
    ([, accounts]) => accounts
  );
  return token.pool === options.pool && token.generation === options.generation
    ? Effect.succeed(
        ask(
          answering(
            grants.feed
              ? both(journal, grants.questions)
              : both(grants.questions, journal),
            union
          )
        )
      )
    : Effect.fail(unavailable());
};

type Loggers = (typeof References.CurrentLoggers)["Service"];

// So many passes in a row may fail to write refusals before that counts as usage
// that cannot be recorded.
const maxFailedWrites = 5;
// A stop does not wait for the next regular pass before it tries again.
const retryMs = 250;
// As many as can wait at once. Whatever comes meanwhile is the next pass's, so
// that refusals never keep the usage records from being delivered and closed.
const maxWrites = 64;

export const usageMaintenance = (
  outbox: Pick<
    Effect.Success<ReturnType<typeof openOutbox>>,
    | "certify"
    | "expiredPending"
    | "flush"
    | "flushWeeks"
    | "lostRefusals"
    | "tools"
    | "writeRefusals"
  >,
  file?: string,
  loggers?: Loggers,
  fresh?: () => boolean,
  tell?: (trouble: UsageTrouble | undefined) => void
) => {
  const ledger = { healthy: false };
  let closing = false;
  const report = usageReporter(outbox.expiredPending, file, fresh);
  // A tick can still be running when the gate empties. Serialize the
  // entire pass, including publication of the expiry reading.
  const serial = Semaphore.makeUnsafe(1);
  // A few failures cost nothing: what was refused is tried again. A database that
  // keeps refusing them would refuse the bookings too, so then the pass fails.
  let inARow = 0;
  const writeAll = Effect.gen(function* writeWaiting() {
    let all = 0;
    for (let n = 0; n < maxWrites; n += 1) {
      const written = yield* outbox.writeRefusals;
      inARow = 0;
      if (written === 0) {
        break;
      }
      all += written;
    }
    return all;
  });
  // A stop gives them up then instead: it must not fail for a refusal.
  const writeRefusals = (ending: boolean) =>
    writeAll.pipe(
      Effect.catchCause((cause) => {
        inARow += 1;
        return Cause.hasInterrupts(cause) ||
          (!ending && inARow >= maxFailedWrites)
          ? Effect.failCause(cause)
          : Effect.succeed(0);
      })
    );
  const again = () => inARow > 0 && inARow < maxFailedWrites;
  // One line a pass, however many it were. Only the number: whose they were is
  // nobody's business in a log.
  const tellLost = (ending: boolean) =>
    Effect.suspend(() => {
      const lost = loggers ? outbox.lostRefusals(ending) : 0;
      return lost > 0 && loggers
        ? Effect.logWarning("denial_record_failed").pipe(
            Effect.provideService(References.CurrentLogAnnotations, { lost }),
            Effect.provideService(References.CurrentLogSpans, []),
            Effect.provideService(References.CurrentLoggers, loggers)
          )
        : Effect.void;
    });
  const passOf = (ending: boolean) =>
    Effect.gen(function* maintainUsage() {
      closing = false;
      yield* tellLost(false);
      const refused = yield* Effect.suspend(() => writeRefusals(ending));
      const delivered = yield* outbox.flush;
      yield* report;
      closing = true;
      const advanced = yield* outbox.certify;
      // After a failure some refusals still wait, and the next pass tries again.
      return advanced || delivered > 0 || refused > 0 || again();
    }).pipe(serial.withPermits(1), privateSql);
  const pass = passOf(false);
  // Only the collector can originate a release. Drain inherited rows
  // even when collection is off. A failed sample must not stop routing.
  const weeks = Effect.gen(function* publishWeeks() {
    if (outbox.tools) {
      yield* outbox.tools.flush().pipe(Effect.ignore);
    }
    const result = yield* outbox.flushWeeks;
    if (result.conflict) {
      (yield* WriterSignals)?.record("tool_week_conflict");
    }
    if (result.conflict && loggers) {
      yield* Effect.logWarning("Ledger refused a conflicting tool week").pipe(
        Effect.provideService(References.CurrentLogAnnotations, {}),
        Effect.provideService(References.CurrentLogSpans, []),
        Effect.provideService(References.CurrentLoggers, loggers)
      );
    }
    return result.delivered > 0;
  }).pipe(
    privateSql,
    Effect.orElseSucceed(() => false)
  );
  const weekTick = weeks.pipe(
    Effect.andThen(Effect.sleep("1 minute")),
    Effect.forever
  );
  // During drain, stop at the first pass without progress. Never wait
  // for the open quarter to close or bypass the ordinary seal checks.
  const drain = passOf(true).pipe(
    Effect.tap(() => (again() ? Effect.sleep(retryMs) : Effect.void)),
    Effect.repeat({ while: (progress) => progress }),
    Effect.andThen(
      weeks.pipe(Effect.repeat({ while: (progress) => progress }))
    ),
    Effect.ensuring(tellLost(true)),
    Effect.asVoid
  );
  let trouble: UsageTrouble | undefined;
  const next = nextPass((failed) => {
    tell?.(failed ? trouble : undefined);
  });
  const tick = pass.pipe(
    Effect.matchCauseEffect({
      onSuccess: () => {
        ledger.healthy = true;
        return next.afterSuccess;
      },
      onFailure: (cause) => {
        ledger.healthy = false;
        trouble = usageTrouble(cause, closing);
        return next.afterFailure(cause);
      },
    }),
    Effect.forever
  );
  return { drain, ledger, tick, weekTick };
};

// How old an answer about all accounts may be when a request uses it, counted
// from the start of its read. A request still checks for itself the lease, the
// key, its own account's record and everything the pool's database holds.
const sharedMs = 500;
// Nobody waits longer for one answer, even if it takes the next check. A request
// asks before its turn and again before it is sent.
const checkMs = 5000;

// A window that has reset since would show its account as used up.
const unreset = (routes: readonly Route[], now: number) =>
  routes.every((route) =>
    route.windows.every(({ resetAt }) => resetAt === null || resetAt > now)
  );

/** Every change of an account counts, before it starts and once it ended. */
const countedAudit = (
  audit: Effect.Success<ReturnType<typeof accountAudit>>,
  changes: ChangeCount
): Effect.Success<ReturnType<typeof accountAudit>> => {
  const counted = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.sync(changes.add).pipe(
      Effect.andThen(work),
      Effect.ensuring(Effect.sync(changes.add))
    );
  return {
    ...audit,
    perform: (...args) => counted(audit.perform(...args)),
    disconnect: (...args) => counted(audit.disconnect(...args)),
  };
};

/** An account that refused has less left than the inventory said, so a second
 * try is chosen from a new one. That says nothing about the records. A 503
 * without the proxy's own word can mean that a record is no longer the same. */
const countedDispatch =
  (
    client: Pick<ReturnType<typeof proxyClient>, "dispatch">,
    changes: ChangeCount,
    readings: ChangeCount
  ): typeof client.dispatch =>
  async (ticket, path, body, signal, ...rest) => {
    let response: Response;
    try {
      response = await client.dispatch(ticket, path, body, signal, ...rest);
    } catch (error) {
      // The proxy may be gone. A caller who left says nothing about it.
      if (signal?.aborted !== true && !isBlockedBeforeSend(error)) {
        changes.add();
      }
      throw error;
    }
    if (response.status === 429 || response.headers.has(refusalHeader)) {
      readings.add();
    } else if (response.status === 503) {
      changes.add();
    }
    return response;
  };

// The last cancelled reader may still be cleaning up when the timer
// joins. Recheck the lease in the new source after that wait, then check
// the local fence synchronously with opening the socket.
export const managedInventory = (
  proxy: Pick<ReturnType<typeof proxyClient>, "inventory"> & {
    readonly completedPauses?: () => number | undefined;
  },
  slots: TeamConfig["slots"],
  lease: Effect.Effect<void, unknown>,
  fresh?: () => boolean,
  changes?: Pick<ChangeCount, "now">
) =>
  shareRead(
    Effect.suspend(() => {
      // The shared source knows whether the proxy read started, even if
      // the scheduler joined a request during its lease check.
      let started = false;
      return Effect.gen(function* readInventory() {
        const pauses = proxy.completedPauses?.();
        const current = yield* ScheduledProbe;
        if (current || fresh) {
          yield* lease;
        }
        return yield* Effect.tryPromise({
          try: async (signal) => {
            if ((current && !current()) || fresh?.() === false) {
              throw unavailable();
            }
            started = true;
            const start = performance.now();
            const routes = await proxy.inventory(signal);
            recordInventoryTime(routes, performance.now() - start, pauses);
            if (!matchesInventory(slots, routes, false)) {
              throw unavailable();
            }
            return routes;
          },
          catch: unavailable,
        });
      }).pipe(
        Effect.timeoutOrElse({
          duration: inventoryDeadlineMs,
          orElse: () =>
            Effect.fail(
              new RoutingError({
                reason: "unavailable",
                inventory: "timeout",
                retryAfterSeconds: 5,
              })
            ),
        }),
        Effect.mapError((failure) => (started ? failure : inventorySkipped))
      );
    }),
    changes && { keepMs: sharedMs, changes, holds: unreset, joins: true }
  );

export const recover = (
  config: TeamConfig,
  token: Generation,
  loggers?: Loggers,
  reportRefusal?: ManagedStartupReporter,
  changes = changeCount()
) =>
  Effect.gen(function* restoreState() {
    const sql = yield* SqlClient.SqlClient;
    const key = Redacted.value(config.credentials);
    const guard = check(token);
    const fresh =
      config.pauseMs === 10_000 ? () => leaseCurrent(token) : undefined;
    const local = guard.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      privateSql
    );
    // A pause that ended before anybody noticed it shows only in its own count.
    const count = {
      now: () => changes.now() + (completedPauses(token) ?? 0),
    };
    const readings = changeCount();
    const client = proxyClient(config.proxySocket, key, config.slots, fresh);
    const proxy = {
      ...client,
      dispatch: countedDispatch(client, changes, readings),
      completedPauses: () => completedPauses(token),
      active: activeDispatches(),
    };
    const inventory = managedInventory(proxy, config.slots, local, fresh, {
      now: () => count.now() + readings.now(),
    });
    const routerOptions = { pool: config.pool, generation: token.generation };
    // Before routing initializes: it reads the grant store's feed then.
    const grants = yield* wireGrants(token, {
      accounts: config.accounts,
      drainMs: config.drainMs,
    });
    // accountAudit runs initializeAdminAuditInTransaction under this lease
    // before either the router or the vault can record a change.
    const signals = yield* WriterSignals;
    const slotDrain = {
      onAbandonFailure: () => signals?.record("drain_abandon_failed"),
      grantPhases: grants.phases,
      liveHolds,
      accounts: config.accounts,
      drainMs: config.drainMs,
    };
    const audit = countedAudit(yield* accountAudit(token, slotDrain), changes);
    const commits = refreshCommits(
      token,
      config,
      slotDrain,
      proxy.matchesSlots
    );
    const costs = learnCosts(config.reserve.basisPoints);
    const progress = writerProgress();
    const router = makeRouter({
      costs,
      onDecided: progress.decided,
      grantExclusions: yield* managedQuestions(token, routerOptions, grants),
      inactiveAccounts: config.inactiveAccounts,
      ...routerOptions,
      check: guard,
      lease: token,
      key: config.routing,
      inventory: inventory.read,
      joinInventory: inventory.join,
      maxAgeMs: config.maxAgeMs,
      maxQueue: config.maxQueue,
      maxWaitMs: config.maxWaitMs,
      pinMs: config.pinMs,
    });
    yield* router.initialize;
    yield* grants.recover;
    yield* router.recover;
    yield* commits.recover;
    const report = outsideReport(signals?.outside);
    const egress = yield* serveEgress({
      ...config.egress,
      check: local,
      ...(fresh && { fresh }),
      onAway: (what) => {
        report.route(what);
      },
      socket: config.socksSocket,
    }).pipe(
      Effect.tapError((failure) =>
        failure instanceof EgressUnavailable
          ? Effect.sync(() => reportRefusal?.(77))
          : Effect.void
      )
    );
    const access = boundAccessClient(config.accessPort, token, fresh);
    // Opening and maintenance own their commits. Only begin and finish
    // participate in the router's transactions.
    const outbox = yield* openOutbox(token, config.tools).pipe(
      Effect.tapError((failure) => {
        if (!(failure instanceof UsageStorageMismatch)) {
          return Effect.void;
        }
        signals?.record(trackingRefusals[failure.table]);
        return loggers
          ? Effect.logError(
              `Restart tracking refused: check ${failure.table}. Restore missing history before running node workers/pools/src/setup/database.ts init.`
            ).pipe(
              Effect.provideService(References.CurrentLogAnnotations, {}),
              Effect.provideService(References.CurrentLogSpans, []),
              Effect.provideService(References.CurrentLoggers, loggers)
            )
          : Effect.void;
      })
    );
    if (loggers) {
      yield* Effect.logInfo(
        outbox.restartTracking ? "Restart tracking on" : "Restart tracking off"
      ).pipe(
        Effect.provideService(References.CurrentLogAnnotations, {}),
        Effect.provideService(References.CurrentLogSpans, []),
        Effect.provideService(References.CurrentLoggers, loggers)
      );
    }
    const { ledger, tick, weekTick, drain } = usageMaintenance(
      outbox,
      config.usageHealth,
      loggers,
      fresh,
      report.usage
    );
    const probe = Effect.suspend(() =>
      ledger.healthy
        ? egress.ready.pipe(
            Effect.tap((ok) => (ok ? Effect.void : refusing("route")))
          )
        : Effect.as(refusing("ledger"), false)
    );
    // Bind the vault only after recovery has returned a runtime. Its
    // requests must share the same admission and drain as model traffic.
    const activate = (
      runtime: StartedPoolRuntime,
      stopping = runtime.isStopped
    ) =>
      Effect.gen(function* startVault() {
        const { verify, disconnect } = yield* serveVault({
          consumer: "pools",
          snapshot: proxy.active.snapshot,
          ttlMs: config.ttlMs,
          expectedBackend: config.expectedBackend,
          readiness: proxy.vaultReady,
          onStore: signals?.secretStore,
          // Without a pause the supervisor stops a pool that is not ready.
          waits: config.pauseMs === 10_000,
          audit,
          commitProof: commits.prepare,
          matchesSlots: proxy.matchesSlots,
          inactiveAccounts: config.inactiveAccounts,
          key,
          accounts: config.accounts,
          serviceAccounts: config.serviceAccounts,
          socket: config.vaultSocket,
          onListenerRefused: () => reportRefusal?.(77),
          // A continuation belongs to the original, already admitted claim.
          // Park it outside the journal transaction. Never replay the exchange.
          check: runtime.waitForConfirmation
            ? runtime.waitForConfirmation.pipe(
                Effect.flatMap((ok) =>
                  ok ? Effect.void : Effect.fail(unavailable())
                ),
                Effect.andThen(local)
              )
            : local,
          ...(fresh && { fresh }),
          holds: (ms) =>
            heldFor(token, ms).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              privateSql
            ),
          run: runtime.run,
          stopping,
        });
        const records = grants.restored.pipe(
          Effect.timeout(1000),
          Effect.andThen(verify),
          // Shorter than the whole check's five seconds. A grant store that fails
          // or a proxy that hangs is no fault of the secret store's, and takes
          // its name back.
          Effect.timeout(4500),
          Effect.tap(() =>
            Effect.sync(() => {
              report.vault(false);
            })
          ),
          Effect.tapError((failure) =>
            Effect.sync(() => {
              report.vault(failure instanceof StoreAway);
            })
          )
        );
        const checked = shareRead(
          vaultProbe(config.slots, proxy, router, records).pipe(
            Effect.filterOrFail((ok) => ok, unavailable)
          ),
          { keepMs: sharedMs, changes: count, joins: false }
        );
        const restored = checked.read.pipe(
          Effect.timeout(checkMs),
          Effect.map(() => !runtime.isStopped() && runtime.fresh()),
          Effect.orElseSucceed(() => false)
        );
        // Forked before runTeam adds its drain finalizer, which therefore
        // runs first: a planned drain waits for a sweep in progress.
        yield* Effect.forkScoped(grants.sweep(runtime));
        const journal = adminJournal(token);
        return {
          disconnect: (account: string, actor: string, deadline: number) =>
            disconnect(
              account,
              actor,
              proxy,
              (who) =>
                journal({
                  action: "accounts.disconnect",
                  actor: who,
                  account,
                  outcome: "ok",
                }),
              deadline
            ),
          restored,
          available: serviceProbe(restored, access, runtime.isStopped),
        };
      });
    return {
      token,
      proxy,
      inventory: {
        read: inventory.current,
        usageCheck,
        accountsOut,
        leftOut,
        usagePages,
        answers,
        renewals: (routes: readonly Route[]) =>
          reportedRenewals(
            { token, slots: config.slots },
            fresh ?? (() => true),
            renewalTroubles(routes)
          ).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
        ...(signals?.availabilityEntry && {
          assess: assessInventory(
            signals.availabilityEntry,
            config,
            token,
            grants.feed !== undefined,
            costs
          ),
        }),
        pauses: proxy.completedPauses,
        lastSuccessAt: inventory.lastSuccessAt,
      },
      router,
      progress,
      report,
      outbox,
      activate,
      access,
      probe,
      tick,
      weekTick,
      drain: drain.pipe(Effect.provideService(SqlClient.SqlClient, sql)),
      ledger,
    };
  });
