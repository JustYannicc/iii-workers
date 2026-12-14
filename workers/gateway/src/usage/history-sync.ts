import { Clock, Context, Effect, Layer, Queue, Result, Stream } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { findInstance, requireKeyDestination } from "../destinations.ts";
import { HistoryIdKey, HistoryPricesUrl } from "../environment.ts";
import { sayFailure, sayRecovered } from "../failure-once.ts";
import type { FailureMemory } from "../failure-once.ts";
import { historySync } from "../history-contract.ts";
import { settings } from "../settings.ts";
import type { Instance } from "../settings.ts";
import { digest } from "./history-ids.ts";
import { importFromManager } from "./history-import.ts";
import { DAY_MS } from "./history-queries.ts";
import { HistoryStore } from "./history-store.ts";
import { historyFailure, managerBase } from "./manager-history.ts";
import { refreshPrices } from "./prices.ts";

export const historySource = (name: string, url: string) =>
  digest(name, managerBase(url));

type HistoryInstance = Instance & {
  readonly history: NonNullable<Instance["history"]>;
};
const hasHistory = (instance: Instance): instance is HistoryInstance =>
  instance.history !== undefined;
type Config = Effect.Success<typeof settings.get>;
const syncKey = (instance: HistoryInstance, config: Config) =>
  digest(
    instance.name,
    instance.history.url,
    instance.history.adminKey,
    config.timeZone,
    config.historyRetentionDays
  );

export class HistoryJobs extends Context.Service<
  HistoryJobs,
  {
    readonly active: Set<string>;
    readonly refusedKeys: Map<string, string>;
    readonly completed: Map<string, number>;
    readonly wake: Queue.Queue<undefined>;
  }
>()("gateway/HistoryJobs") {
  static readonly layer = Layer.effect(HistoryJobs)(
    Effect.gen(function* jobs() {
      return {
        active: new Set<string>(),
        refusedKeys: new Map<string, string>(),
        completed: new Map<string, number>(),
        wake: yield* Queue.sliding<undefined>(1),
      };
    })
  );
}

const finished = (jobs: typeof HistoryJobs.Service, key: string) =>
  Effect.gen(function* recordCompletion() {
    jobs.completed.set(key, yield* Clock.currentTimeMillis);
    yield* Queue.offer(jobs.wake, undefined);
  });

/** Register functions before starting one clock for the configured history sources. */
export const historyStartupLayer = Layer.effectDiscard(
  Effect.gen(function* startHistory() {
    const jobs = yield* HistoryJobs;
    const failures: FailureMemory = new Map();
    yield* settings.changes.pipe(
      Stream.runForEach(() => Queue.offer(jobs.wake, undefined)),
      Effect.forkScoped
    );
    const schedule = Effect.gen(function* scheduleHistory() {
      const config = yield* settings.get;
      const now = yield* Clock.currentTimeMillis;
      const freshFor = config.historyStaleMinutes * 60_000;
      let next = Infinity;
      const due: HistoryInstance[] = [];
      const instances = config.instances.filter(hasHistory);
      const keys = new Set(
        instances.map((instance) => syncKey(instance, config))
      );
      for (const previous of jobs.completed.keys()) {
        if (!keys.has(previous)) {
          jobs.completed.delete(previous);
        }
      }
      for (const instance of instances) {
        if (
          jobs.active.has(historySource(instance.name, instance.history.url))
        ) {
          continue;
        }
        const until =
          (jobs.completed.get(syncKey(instance, config)) ?? -Infinity) +
          freshFor;
        if (until <= now) {
          due.push(instance);
        } else {
          next = Math.min(next, until);
        }
      }
      if (due.length > 0) {
        yield* Effect.forEach(
          due,
          (instance) =>
            call(
              historySync,
              { instance: instance.name, reconcile: true },
              { timeout: "24 hours" }
            ).pipe(
              Effect.tap(() =>
                sayRecovered(failures, instance.name, "the history sync")
              ),
              Effect.catchCause((cause) =>
                sayFailure(
                  failures,
                  instance.name,
                  "the history sync",
                  cause
                ).pipe(
                  Effect.andThen(finished(jobs, syncKey(instance, config)))
                )
              )
            ),
          { concurrency: "unbounded", discard: true }
        );
        return;
      }
      const wake = Queue.take(jobs.wake);
      yield* Number.isFinite(next)
        ? Effect.race(wake, Effect.sleep(next - now))
        : wake;
    });
    yield* Effect.forever(schedule).pipe(Effect.forkScoped);
  })
);

const syncSource = (
  instance: HistoryInstance,
  config: Config,
  source: string,
  reconcile: boolean,
  refusedKeys: Map<string, string>
) =>
  Effect.gen(function* sync() {
    const { history } = instance;
    yield* requireKeyDestination(
      instance.name,
      "history",
      history.url,
      history.adminKey
    );
    const store = yield* HistoryStore;
    const idKey = yield* HistoryIdKey;
    if (idKey === undefined) {
      return yield* historyFailure(
        "Set GATEWAY_HISTORY_ID_KEY in the gateway's environment to use history."
      );
    }
    const pricesUrl = yield* HistoryPricesUrl;
    const log = yield* EvlogLogger;
    log.set({
      gateway: { instance: instance.name },
      history: { source: "CPA Manager Plus" },
    });
    const now = yield* Clock.currentTimeMillis;
    const cutoff = Math.max(1, now - config.historyRetentionDays * DAY_MS);
    for (const savedSource of yield* store("historySources")) {
      while (yield* store("pruneBatch", savedSource, cutoff)) {
        yield* Effect.yieldNow;
      }
    }
    while (yield* store("rebucketBatch", source, config.timeZone)) {
      yield* Effect.yieldNow;
    }
    const [imported] = yield* Effect.all(
      [
        importFromManager({
          store,
          source,
          idKey,
          refusedKeys,
          config: history,
          timeout: config.requestSeconds,
          now,
          cutoff,
          pagePauseMs: config.historyPagePauseMs,
          timeZone: config.timeZone,
          reconcileDays: reconcile ? config.historyReconcileDays : 0,
          reconcileRequests: config.historyReconcileRequests,
        }).pipe(Effect.result),
        refreshPrices(store, pricesUrl, config.requestSeconds, now),
      ],
      { concurrency: 2 }
    );
    if (Result.isFailure(imported)) {
      return yield* imported.failure;
    }
    const rowsAdded = imported.success;
    log.set({ history: { rowsAdded } });
    return { rowsAdded };
  });

export const historySyncLive = implement(
  historySync,
  ({ instance: name, reconcile = true }) =>
    Effect.gen(function* syncHistory() {
      const config = yield* settings.get;
      const instance = findInstance(config.instances, name);
      if (instance === undefined && name !== undefined) {
        return yield* historyFailure(
          "The selected gateway instance is not configured."
        );
      }
      if (instance === undefined || !hasHistory(instance)) {
        return { rowsAdded: 0 };
      }
      const { history } = instance;
      const source = historySource(instance.name, history.url);
      const jobs = yield* HistoryJobs;
      if (jobs.active.has(source)) {
        return { rowsAdded: 0 };
      }
      jobs.active.add(source);
      return yield* syncSource(
        instance,
        config,
        source,
        reconcile,
        jobs.refusedKeys
      ).pipe(
        Effect.ensuring(
          Effect.gen(function* complete() {
            jobs.active.delete(source);
            yield* finished(jobs, syncKey(instance, config));
          })
        )
      );
    })
);
