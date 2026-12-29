import { Clock, Context, Effect, References } from "effect";
import { constUndefined } from "effect/Function";
import { RefusedBy } from "iii-effect-adapters/pool-runtime";
import type { StartedPoolRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";

import { withRenewals } from "../proxy/accounts-out.ts";
import type { AccountOut } from "../proxy/accounts-out.ts";
import type { AnswersWord } from "../proxy/answers.ts";
import type { LeftOut } from "../proxy/left-out.ts";
import type { RenewalTrouble } from "../proxy/renewal-trouble.ts";
import type { SilentPage } from "../proxy/usage-pages.ts";
import type { UsageCheck } from "../proxy/usage-shape.ts";
import { RoutingError } from "../routing/router.ts";
import type {
  MissedReason,
  TeamAvailability,
  WriterRecorder,
} from "./writer-signals.ts";
import { missedReasons, WriterSignals } from "./writer-signals.ts";

const minute = 60_000;
const phase = 35_000;

// Leave 20 seconds for inventory and one publication tick before :01.
export const nextProbe = (now: number) =>
  Math.floor((now - phase) / minute) * minute + minute + phase;

// Only a read started by this task inherits the guard. Joining a read
// already started by a request cannot change that request's authority.
export const ScheduledProbe = Context.Reference<(() => boolean) | null>(
  "gateway/ScheduledProbe",
  { defaultValue: () => null }
);

// A scheduled subscriber can join a request that is still checking its lease.
export const inventorySkipped = Symbol("inventorySkipped");

interface Inventory<A> {
  readonly read: Effect.Effect<A, unknown>;
  readonly usageCheck?: (routes: A) => UsageCheck | undefined;
  readonly leftOut?: (routes: A) => LeftOut | undefined;
  readonly usagePages?: (routes: A) => readonly SilentPage[] | undefined;
  readonly answers?: (routes: A) => readonly AnswersWord[] | undefined;
  readonly accountsOut?: (routes: A) => readonly AccountOut[] | undefined;
  readonly renewals?: (
    routes: A
  ) => Effect.Effect<readonly RenewalTrouble[] | null | undefined>;
  readonly assess?: (routes: A) => Effect.Effect<TeamAvailability, unknown>;
  readonly pauses?: () => number | undefined;
}

const observationsOf = <A>(
  inventory: Inventory<A>,
  result: { readonly routes: A } | false | undefined
) =>
  Effect.gen(function* observe() {
    if (result === undefined || result === false) {
      return;
    }
    const { routes } = result;
    const renewals = yield* inventory.renewals?.(routes) ?? Effect.undefined;
    return {
      accountsOut: withRenewals(inventory.accountsOut?.(routes), renewals),
      leftOut: inventory.leftOut?.(routes),
      usagePages: inventory.usagePages?.(routes),
      answers: inventory.answers?.(routes),
      renewals,
      usage: inventory.usageCheck?.(routes),
    };
  });

/** The routes, false if the read failed, undefined if it never began, and why
 * there are none.
 * The gate tells its reason through the caller's context. The read can belong
 * to another caller, so its own failure says why. */
const readOnce = <A>(
  runtime: Pick<StartedPoolRuntime, "run">,
  inventory: Inventory<A>,
  current: () => boolean
) =>
  Effect.gen(function* readScheduled() {
    let why: MissedReason = "unknown";
    const result = yield* runtime
      .run(
        Effect.suspend(() => {
          if (!current()) {
            // Nobody records it for a writer that is stopping.
            why = "lease";
            return Effect.fail("stopped");
          }
          return inventory.read.pipe(
            Effect.provideService(ScheduledProbe, current),
            Effect.match({
              onFailure: (error) => {
                if (error === inventorySkipped) {
                  why = "lease";
                  return;
                }
                why =
                  error instanceof RoutingError && error.inventory === "timeout"
                    ? "proxy_slow"
                    : "proxy_failed";
                return false as const;
              },
              onSuccess: (routes) => ({ routes }),
            })
          );
        })
      )
      .pipe(
        Effect.provideService(RefusedBy, (check) => {
          const named = missedReasons.find((reason) => reason === check);
          if (why === "unknown" && named) {
            why = named;
          }
        }),
        privateSql,
        Effect.orElseSucceed(constUndefined)
      );
    const none = result === undefined || result === false;
    return { result, why: none ? why : undefined };
  });

const publishScheduled = (
  signals:
    | Pick<
        WriterRecorder,
        | "accountsOut"
        | "answers"
        | "leftOut"
        | "record"
        | "renewals"
        | "usagePages"
      >
    | undefined,
  observed: Effect.Success<ReturnType<typeof observationsOf>>,
  ok: boolean
) => {
  signals?.renewals?.(observed?.renewals);
  signals?.leftOut?.(observed?.leftOut);
  signals?.accountsOut?.(observed?.accountsOut);
  signals?.usagePages?.(observed?.usagePages);
  signals?.answers?.(observed?.answers);
  signals?.record(
    ok ? "scheduled_inventory_available" : "scheduled_inventory_unavailable",
    observed?.usage
  );
};

export const idleProbe = <A>(
  runtime: Pick<
    StartedPoolRuntime,
    "run" | "fresh" | "isStopped" | "confirmation"
  >,
  inventory: Inventory<A>,
  stopping: () => boolean,
  ledger: { readonly healthy: boolean },
  loggers: (typeof References.CurrentLoggers)["Service"]
) => {
  const stopped = () => stopping() || runtime.isStopped();
  const current = () => !stopped() && runtime.fresh();
  return Effect.gen(function* maintainAccounts() {
    const signals = yield* WriterSignals;
    // The first Ledger flush starts alongside the listener. Until it
    // succeeds, runtime.run cannot admit even the initial probe.
    while (!ledger.healthy && !stopped()) {
      yield* Effect.sleep(100);
    }
    let previous: boolean | undefined;
    let assessing = false;
    const tell = (reason: MissedReason | undefined) => {
      if (reason) {
        signals?.missed?.(reason);
      }
    };
    const skip = (reason: MissedReason) => {
      tell(reason);
      signals?.record("scheduled_inventory_skipped");
    };
    const tick = Effect.gen(function* checkInventory() {
      const pauses = inventory.pauses?.();
      const { result, why } = yield* readOnce(runtime, inventory, current);
      const observed = stopped()
        ? undefined
        : yield* observationsOf(inventory, result);
      if (stopped()) {
        return;
      }
      tell(why);
      if (result === undefined) {
        // A refused start or failed lease check never reached the proxy.
        signals?.record("scheduled_inventory_skipped");
        return;
      }
      const ok = result !== false;
      publishScheduled(signals, observed, ok);
      const { assess } = inventory;
      if (
        result !== false &&
        assess &&
        !assessing &&
        signals?.beginAvailability
      ) {
        const valid = () => current() && pauses === inventory.pauses?.();
        if (valid()) {
          const publish = signals.beginAvailability(
            valid,
            runtime.confirmation
          );
          assessing = true;
          // Keep observation outside runtime.run and off the shared read.
          // A slow cancellation cannot pile up more observer connections.
          yield* Effect.forkChild(
            Effect.suspend(() => assess(result.routes)).pipe(
              Effect.timeout(1000),
              Effect.tap((sample) =>
                Effect.sync(() => {
                  publish(sample);
                })
              ),
              Effect.catchCause(() => Effect.void),
              Effect.ensuring(
                Effect.sync(() => {
                  assessing = false;
                })
              )
            )
          );
        }
      }
      if (ok !== previous) {
        previous = ok;
        yield* (
          ok
            ? Effect.logInfo("Scheduled inventory available")
            : Effect.logWarning("Scheduled inventory unavailable")
        ).pipe(
          Effect.provideService(References.CurrentLogAnnotations, {}),
          Effect.provideService(References.CurrentLogSpans, []),
          Effect.provideService(References.CurrentLoggers, loggers)
        );
      }
    });
    let at = yield* Clock.currentTimeMillis;
    let due = at;
    while (!stopped()) {
      if (at < due) {
        // A timer can end just before the clock reaches its second. Then the
        // same start is still due, and the next round waits for the rest.
        yield* Effect.sleep(due - at);
        at = yield* Clock.currentTimeMillis;
        continue;
      }
      const late = at >= due + 5000;
      due = nextProbe(at);
      if (late) {
        skip("late");
        continue;
      }
      yield* tick;
      at = yield* Clock.currentTimeMillis;
      // Only a read can span a scheduled start. Never replay the gap.
      if (at >= due && !stopped()) {
        skip("still_reading");
        due = nextProbe(at);
      }
    }
  });
};
