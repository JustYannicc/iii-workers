import { Clock, Context, Effect, Layer, Result, Scope, Stream } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { findInstance, requireKeyDestination } from "../destinations.ts";
import { HistoryFile } from "../environment.ts";
import { historySync } from "../history-contract.ts";
import { settings } from "../settings.ts";
import {
  ensureHistoryZone,
  localHistory,
  withHistoryDb,
} from "./history-db.ts";
import { digest } from "./history-ids.ts";
import { importFromManager } from "./history-import.ts";
import { historyFailure, managerBase } from "./manager-history.ts";
import { refreshPrices } from "./prices.ts";

export const historySource = (name: string, url: string) =>
  digest(name, managerBase(url));

export class HistoryJobs extends Context.Service<
  HistoryJobs,
  {
    readonly active: Set<string>;
    readonly refusedKeys: Map<string, string>;
    readonly schedule: (
      name: string,
      reconcile: boolean
    ) => Effect.Effect<void>;
  }
>()("gateway/HistoryJobs") {
  static readonly layer = Layer.effect(HistoryJobs)(
    Effect.gen(function* jobs() {
      const scope = yield* Scope.Scope;
      const context = yield* Effect.context<IIIWorker>();
      const pending = new Set<string>();
      return {
        active: new Set<string>(),
        refusedKeys: new Map<string, string>(),
        schedule: (name, reconcile) =>
          Effect.gen(function* schedule() {
            if (pending.has(name)) {
              return;
            }
            pending.add(name);
            // The SDK defaults to 30 seconds. The backfill can take hundreds of HTTP calls.
            yield* call(
              historySync,
              { instance: name, reconcile },
              { timeout: "24 hours" }
            ).pipe(
              Effect.ignore,
              Effect.ensuring(
                Effect.sync(() => {
                  pending.delete(name);
                })
              ),
              Effect.provide(context),
              Effect.forkIn(scope)
            );
          }),
      };
    })
  );
}

/** Run after the worker has registered its functions. Read-triggered syncs use the same service. */
export const historyStartupLayer = Layer.effectDiscard(
  Effect.gen(function* startHistory() {
    const jobs = yield* HistoryJobs;
    yield* settings.changes.pipe(
      Stream.map(({ instances }) =>
        instances.filter(({ history }) => history !== undefined)
      ),
      Stream.filter((instances) => instances.length > 0),
      Stream.take(1),
      Stream.runForEach((instances) =>
        Effect.forEach(instances, ({ name }) => jobs.schedule(name, false), {
          discard: true,
        })
      ),
      Effect.forkScoped
    );
  })
);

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
      if (instance?.history === undefined) {
        return { rowsAdded: 0 };
      }
      const { history } = instance;
      yield* requireKeyDestination(
        instance.name,
        "history",
        history.url,
        history.adminKey
      );
      const path = yield* HistoryFile;
      const source = historySource(instance.name, history.url);
      const log = yield* EvlogLogger;
      log.set({
        gateway: { instance: instance.name },
        history: { source: "CPA Manager Plus" },
      });
      const { active, refusedKeys } = yield* HistoryJobs;
      const lock = digest(path, source);
      if (active.has(lock)) {
        return { rowsAdded: 0 };
      }
      active.add(lock);
      return yield* withHistoryDb(path, (db, idKey) =>
        Effect.gen(function* syncWithStore() {
          yield* localHistory(() => {
            ensureHistoryZone(db, source, config.timeZone);
          });
          const now = yield* Clock.currentTimeMillis;
          const [imported] = yield* Effect.all(
            [
              importFromManager({
                db,
                source,
                idKey,
                refusedKeys,
                config: history,
                timeout: config.requestSeconds,
                now,
                timeZone: config.timeZone,
                reconcileDays: reconcile ? config.historyReconcileDays : 0,
                reconcileRequests: config.historyReconcileRequests,
              }).pipe(Effect.result),
              refreshPrices(
                db,
                config.historyPricesUrl,
                config.requestSeconds,
                now
              ),
            ],
            { concurrency: 2 }
          );
          if (Result.isFailure(imported)) {
            return yield* imported.failure;
          }
          const rowsAdded = imported.success;
          log.set({ history: { rowsAdded } });
          return { rowsAdded };
        })
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            active.delete(lock);
          })
        )
      );
    })
);
