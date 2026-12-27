import { Clock, Context, Effect, References } from "effect";
import { constUndefined } from "effect/Function";
import type { StartedPoolRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";

import type { LeftOut } from "../proxy/left-out.ts";
import type { RenewalTrouble } from "../proxy/renewal-trouble.ts";
import type { UsageCheck } from "../proxy/usage-shape.ts";
import type { TeamAvailability, WriterRecorder } from "./writer-signals.ts";
import { WriterSignals } from "./writer-signals.ts";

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
    return {
      leftOut: inventory.leftOut?.(routes),
      renewals: yield* inventory.renewals?.(routes) ?? Effect.undefined,
      usage: inventory.usageCheck?.(routes),
    };
  });

const publishScheduled = (
  signals: Pick<WriterRecorder, "leftOut" | "record" | "renewals"> | undefined,
  observed: Effect.Success<ReturnType<typeof observationsOf>>,
  ok: boolean
) => {
  signals?.renewals?.(observed?.renewals);
  signals?.leftOut?.(observed?.leftOut);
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
    const tick = Effect.gen(function* checkInventory() {
      const pauses = inventory.pauses?.();
      const result = yield* runtime
        .run(
          Effect.suspend(() =>
            current()
              ? inventory.read.pipe(
                  Effect.provideService(ScheduledProbe, current),
                  Effect.match({
                    onFailure: (error) =>
                      error === inventorySkipped ? undefined : (false as const),
                    onSuccess: (routes) => ({ routes }),
                  })
                )
              : Effect.fail("stopped")
          )
        )
        .pipe(privateSql, Effect.orElseSucceed(constUndefined));
      const observed = stopped()
        ? undefined
        : yield* observationsOf(inventory, result);
      if (stopped()) {
        return;
      }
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
    let last = yield* Clock.currentTimeMillis;
    if (!stopped()) {
      yield* tick;
    }
    while (!stopped()) {
      const now = yield* Clock.currentTimeMillis;
      // A previous read can span a scheduled start. Never replay the gap.
      if (now >= nextProbe(last)) {
        signals?.record("scheduled_inventory_skipped");
        last = now;
      }
      const due = nextProbe(Math.max(last, now));
      yield* Effect.sleep(due - now);
      const at = yield* Clock.currentTimeMillis;
      if (stopped() || at < due) {
        continue;
      }
      last = at;
      if (at < due + 5000) {
        yield* tick;
      } else {
        signals?.record("scheduled_inventory_skipped");
      }
    }
  });
};
