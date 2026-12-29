import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Queue,
  Result,
  Stream,
} from "effect";
import { call, EvlogLogger, implement, saidOnce } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import { findInstance, requireKeyDestination } from "../destinations.ts";
import { HistoryPricesUrl } from "../environment.ts";
import { historySync } from "../history-contract.ts";
import { settings } from "../settings.ts";
import type { Instance } from "../settings.ts";
import { resolveHistoryIdKey } from "./history-id-key.ts";
import { digest } from "./history-ids.ts";
import { importFromManager } from "./history-import.ts";
import type { AdminKey } from "./history-import.ts";
import { DAY_MS } from "./history-queries.ts";
import {
  newHistoryQuotaSummary,
  pruneHistoryToSize,
  sayHistoryQuotaPrune,
} from "./history-quota.ts";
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
    instance.history.adminKey ?? "",
    config.timeZone,
    config.historyRetentionDays,
    config.historyMaxPageBytes,
    config.historyMaxPagesPerSync,
    config.historyMaxFileBytes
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
              // A failure, a defect included, is said once per change; the next sync then waits
              // its usual time instead of retrying at once.
              saidOnce(`the history sync of ${instance.name}`),
              Effect.flatMap((synced) =>
                Option.isSome(synced)
                  ? Effect.void
                  : finished(jobs, syncKey(instance, config))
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

const fromSecret = (ref: string) => ({
  label: ref,
  read: resolveSecret(ref).pipe(
    Effect.mapError(() =>
      historyFailure("The CPA Manager Plus admin secret could not be resolved.")
    )
  ),
});

/**
 * One sync of one source: the file's upkeep (old rows, a new time zone, its size, the prices) and, with
 * an admin key, what Manager Plus has that the file has not.
 */
const syncSource = <R>(input: {
  readonly name: string;
  readonly url: string;
  readonly source: string;
  readonly config: Pick<
    Config,
    | "historyMaxFileBytes"
    | "historyMaxPageBytes"
    | "historyMaxPagesPerSync"
    | "historyPagePauseMs"
    | "historyReconcileDays"
    | "historyReconcileRequests"
    | "historyRetentionDays"
    | "requestSeconds"
    | "timeZone"
  >;
  readonly reconcile: boolean;
  readonly refusedKeys: Map<string, string>;
  readonly adminKey: AdminKey<R> | undefined;
  /** The sources without a key, which only `history fetch` adds to. */
  readonly fetched: readonly string[];
}) =>
  Effect.gen(function* sync() {
    const {
      adminKey,
      config,
      fetched,
      name,
      reconcile,
      refusedKeys,
      source,
      url,
    } = input;
    const idKey = yield* resolveHistoryIdKey();
    const store = (yield* HistoryStore).withKey(idKey);
    const pricesUrl = yield* HistoryPricesUrl;
    const log = yield* EvlogLogger;
    log.set({
      gateway: { instance: name },
      history: { source: "CPA Manager Plus" },
    });
    const now = yield* Clock.currentTimeMillis;
    const cutoff = Math.max(1, now - config.historyRetentionDays * DAY_MS);
    const quota = newHistoryQuotaSummary();
    for (const savedSource of yield* store("historySources")) {
      while (yield* store("pruneBatch", savedSource, cutoff)) {
        yield* Effect.yieldNow;
      }
    }
    while (yield* store("rebucketBatch", source, config.timeZone)) {
      yield* Effect.yieldNow;
    }
    const reserveBytes = Math.max(
      0,
      config.historyMaxFileBytes - config.historyMaxPageBytes - 1024 * 1024
    );
    // Outside the import, which keeps its own failures: the status names this one too.
    const fit = (targetBytes: number) =>
      pruneHistoryToSize(
        store,
        targetBytes,
        config.historyMaxFileBytes,
        fetched,
        quota
      ).pipe(
        Effect.tapError(({ message }) =>
          store("markError", source, message).pipe(Effect.ignore)
        ),
        Effect.tapError(() => sayHistoryQuotaPrune(quota))
      );
    if (adminKey !== undefined) {
      // A source that never synced has no row yet to keep the failure in.
      yield* store("markAttempt", source, now);
    }
    yield* fit(
      adminKey === undefined ? config.historyMaxFileBytes : reserveBytes
    );
    const [imported] = yield* Effect.all(
      [
        adminKey === undefined
          ? Effect.succeed(Result.succeed(0))
          : importFromManager({
              store,
              source,
              idKey,
              refusedKeys,
              url,
              adminKey,
              maxPageBytes: config.historyMaxPageBytes,
              maxPagesPerSync: config.historyMaxPagesPerSync,
              maxFileBytes: config.historyMaxFileBytes,
              makeRoom: (targetBytes, maxBytes) =>
                pruneHistoryToSize(
                  store,
                  targetBytes,
                  maxBytes,
                  fetched,
                  quota
                ),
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
    ).pipe(Effect.tapError(() => sayHistoryQuotaPrune(quota)));
    if (Result.isFailure(imported)) {
      yield* sayHistoryQuotaPrune(quota);
      return yield* imported.failure;
    }
    yield* fit(config.historyMaxFileBytes);
    yield* sayHistoryQuotaPrune(quota);
    if (adminKey === undefined) {
      yield* store("clearError", source);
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
      if (history.adminKey !== undefined) {
        yield* requireKeyDestination(
          instance.name,
          "history",
          history.url,
          history.adminKey
        );
      }
      jobs.active.add(source);
      return yield* syncSource({
        adminKey:
          history.adminKey === undefined
            ? undefined
            : fromSecret(history.adminKey),
        config,
        fetched: config.instances
          .filter(hasHistory)
          .filter((other) => other.history.adminKey === undefined)
          .map((other) => historySource(other.name, other.history.url)),
        name: instance.name,
        reconcile,
        refusedKeys: jobs.refusedKeys,
        source,
        url: history.url,
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* complete() {
            jobs.active.delete(source);
            yield* finished(jobs, syncKey(instance, config));
          })
        )
      );
    })
);
