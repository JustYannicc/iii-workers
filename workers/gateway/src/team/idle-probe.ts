import { Clock, Effect, References } from "effect";
import type { StartedPoolRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";

const minute = 60_000;
const phase = 35_000;

// Leave 20 seconds for inventory and one publication tick before :01.
export const nextProbe = (now: number) =>
  Math.floor((now - phase) / minute) * minute + minute + phase;

interface Inventory {
  readonly read: Effect.Effect<unknown, unknown>;
  readonly lastSuccessAt: () => number | undefined;
}

export const idleProbe = (
  runtime: Pick<StartedPoolRuntime, "run" | "fresh" | "isStopped">,
  inventory: Inventory,
  closing: () => boolean,
  ledger: { readonly healthy: boolean },
  loggers: (typeof References.CurrentLoggers)["Service"]
) =>
  Effect.gen(function* maintainAccounts() {
    const stopped = () => closing() || runtime.isStopped();
    // The first Ledger flush starts alongside the listener. Until it
    // succeeds, runtime.run cannot admit even the initial probe.
    while (!ledger.healthy && !stopped()) {
      yield* Effect.sleep(100);
    }
    const attempt = runtime
      .run(
        Effect.gen(function* probeIfDue() {
          const now = yield* Clock.currentTimeMillis;
          const completed = inventory.lastSuccessAt();
          // Even a successful read can reuse 45-second-old evidence.
          // Only skip within the remaining 15 seconds of this minute.
          if (
            completed !== undefined &&
            now >= completed &&
            now - completed < 15_000
          ) {
            return;
          }
          if (stopped() || !runtime.fresh()) {
            return yield* Effect.fail("stopped");
          }
          yield* inventory.read;
        })
      )
      .pipe(privateSql, Effect.isSuccess);
    let previous: boolean | undefined;
    const tick = Effect.gen(function* checkInventory() {
      const ok = yield* attempt;
      if (ok !== previous && !stopped()) {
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
      const due = nextProbe(Math.max(last, now));
      yield* Effect.sleep(due - now);
      const at = yield* Clock.currentTimeMillis;
      if (!stopped() && at >= due && at < due + 5000) {
        last = due;
        yield* tick;
      }
    }
  });
