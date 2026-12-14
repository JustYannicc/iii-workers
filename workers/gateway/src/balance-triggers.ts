// Coalesce changes per instance. Each instance has at most one run and one reset timer.
import {
  Clock,
  Context,
  Duration,
  Effect,
  Fiber,
  Layer,
  Scope,
  Stream,
} from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { balanceRun } from "./balance-contract.ts";
import type { TriggerKind } from "./balance-contract.ts";
import { sayFailure, sayRecovered } from "./failure-once.ts";
import type { FailureMemory } from "./failure-once.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";

const COALESCE = Duration.seconds(2);
const INITIAL_BACKOFF_MS = 2000;
const MAX_BACKOFF_MS = 300_000;
// Node fires a timer longer than about 24.8 days at once.
const LONGEST_TIMER_MS = 20 * 24 * 3_600_000;

interface InstanceRuns {
  readonly pending: Set<TriggerKind>;
  running: boolean;
  lastRun?: number;
  backoffMs: number;
  retryAt: number;
  timer: Fiber.Fiber<void> | undefined;
}

export class BalanceTriggers extends Context.Service<
  BalanceTriggers,
  {
    readonly nudge: (
      instance: string,
      trigger: TriggerKind
    ) => Effect.Effect<void>;
    readonly request: (instance: string) => Effect.Effect<void>;
  }
>()("gateway/BalanceTriggers") {}

export const balanceTriggersLayer = (
  options: { readonly coalesce?: Duration.Input } = {}
) =>
  Layer.effect(BalanceTriggers)(
    Effect.gen(function* triggers() {
      const context = yield* Effect.context<IIIWorker | CurrentSettings>();
      const scope = yield* Scope.Scope;
      const coalesce = Duration.fromInputUnsafe(options.coalesce ?? COALESCE);
      const instances = new Map<string, InstanceRuns>();
      const failures: FailureMemory = new Map();

      const nudge = (
        instance: string,
        trigger: TriggerKind
      ): Effect.Effect<void> =>
        Effect.gen(function* queueRun() {
          const state = instances.get(instance);
          if (state === undefined) {
            return;
          }
          state.pending.add(trigger);
          if (state.running) {
            return;
          }
          state.running = true;
          yield* run(instance, state).pipe(
            Effect.provide(context),
            Effect.forkIn(scope, { uninterruptible: false })
          );
        }).pipe(Effect.uninterruptible);

      const run = (instance: string, state: InstanceRuns) =>
        Effect.gen(function* runPending() {
          while (state.pending.size > 0) {
            const now = yield* Clock.currentTimeMillis;
            const delay = Math.max(
              Duration.toMillis(coalesce),
              state.retryAt - now
            );
            yield* Effect.sleep(Duration.millis(delay));
            if (instances.get(instance) !== state) {
              return;
            }
            const trigger = [...state.pending];
            state.pending.clear();
            // A run prompted by a change supersedes the previous reset timer.
            if (state.timer !== undefined) {
              yield* Fiber.interrupt(state.timer);
              state.timer = undefined;
            }
            const result = yield* call(balanceRun, { instance, trigger }).pipe(
              Effect.tap(() =>
                sayRecovered(failures, instance, "the balance run")
              ),
              Effect.catchCause((cause) =>
                sayFailure(failures, instance, "the balance run", cause).pipe(
                  Effect.as(undefined)
                )
              )
            );
            const finishedAt = yield* Clock.currentTimeMillis;
            state.lastRun = finishedAt;
            state.backoffMs =
              result === undefined
                ? Math.min(
                    MAX_BACKOFF_MS,
                    Math.max(INITIAL_BACKOFF_MS, state.backoffMs * 2)
                  )
                : 0;
            state.retryAt = finishedAt + state.backoffMs;
            const next = Date.parse(result?.nextAt ?? "");
            if (instances.get(instance) === state && Number.isFinite(next)) {
              const wait = Math.min(
                LONGEST_TIMER_MS,
                Math.max(0, next - finishedAt)
              );
              state.timer = yield* Effect.sleep(Duration.millis(wait)).pipe(
                Effect.andThen(nudge(instance, "reset")),
                Effect.forkIn(scope)
              );
            }
          }
          state.running = false;
        });

      const request = (instance: string) =>
        Effect.gen(function* checkStale() {
          const { balance } = yield* settings.get;
          const now = yield* Clock.currentTimeMillis;
          const state = instances.get(instance);
          if (
            state?.lastRun !== undefined &&
            !state.running &&
            (state.backoffMs > 0 ||
              now - state.lastRun > balance.staleMinutes * 60_000)
          ) {
            yield* nudge(instance, "stale");
          }
        }).pipe(Effect.provide(context));

      let seen: string | undefined;
      yield* settings.changes.pipe(
        Stream.runForEach(({ balance, instances: configured }) =>
          Effect.gen(function* followSettings() {
            const next = JSON.stringify(balance);
            const changed = seen !== undefined && seen !== next;
            seen = next;
            const names = new Set(configured.map(({ name }) => name));
            for (const [name, state] of instances) {
              if (!names.has(name)) {
                instances.delete(name);
                if (state.timer !== undefined) {
                  yield* Fiber.interrupt(state.timer);
                }
              }
            }
            for (const name of names) {
              if (!instances.has(name)) {
                instances.set(name, {
                  backoffMs: 0,
                  retryAt: 0,
                  pending: new Set(),
                  running: false,
                  timer: undefined,
                });
                yield* nudge(name, "start");
              } else if (changed) {
                yield* nudge(name, "settings");
              }
            }
          })
        ),
        Effect.forkScoped
      );

      return { nudge, request };
    })
  );

/** Nudge the balancer when the worker runs one; a no-op in a test that has none. */
export const nudgeBalance = (instance: string, trigger: TriggerKind) =>
  Effect.serviceOption(BalanceTriggers).pipe(
    Effect.flatMap((found) =>
      found._tag === "Some" ? found.value.nudge(instance, trigger) : Effect.void
    )
  );
