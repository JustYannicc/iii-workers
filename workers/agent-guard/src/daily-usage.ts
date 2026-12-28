import { Clock, Effect, Ref } from "effect";
import { KeyValueStore } from "effect/persistence";
import { callerIs, EvlogLogger, implement, settingsEntryId } from "iii-effect";
import { IIIWorker } from "iii-effect/client";

import { dailyUsage, UsageUnavailable } from "./contracts.ts";
import type { Registry } from "./decide.ts";
import { inventoryMatcher } from "./globs.ts";
import { countIn, dayKey, windowsOf } from "./rates.ts";
import type { RateLimit } from "./rates.ts";
import type { RegistryRef } from "./registry.ts";
import { settings } from "./settings.ts";

// Match before dropping minute-only rules. They can shadow a wider daily rule.
const groupsOf = (registry: Registry, limits: readonly RateLimit[]) => {
  const match = inventoryMatcher(limits.map((limit) => limit.functions));
  const registered = new Map<string, Set<string>>();
  const fallback = new Map<string, Set<string>>();
  for (const fn of registry.values()) {
    if (fn.worker === "") {
      continue;
    }
    for (const namespace of [fn.namespace, undefined]) {
      const pattern = match(fn.function_id, namespace);
      if (pattern !== undefined) {
        const groups = namespace === undefined ? fallback : registered;
        const workers = groups.get(pattern) ?? new Set<string>();
        workers.add(fn.worker);
        groups.set(pattern, workers);
      }
    }
  }
  const groupsInOrder = [];
  for (const { functions, perDay } of limits) {
    const qualified = registered.get(functions);
    const unqualified = fallback.get(functions);
    if (
      perDay !== undefined &&
      (qualified !== undefined || unqualified !== undefined)
    ) {
      groupsInOrder.push({
        functions,
        limit: perDay,
        qualified: [...(qualified ?? [])],
        unqualified: [...(unqualified ?? [])],
      });
    }
    registered.delete(functions);
    fallback.delete(functions);
  }
  return groupsInOrder;
};

/** One read per shared counter. A missing key is unused. A failed read is unknown. */
export const dailyCounts = (
  registry: Registry,
  limits: readonly RateLimit[],
  now: Date
) =>
  Effect.gen(function* readCounts() {
    const kv = yield* KeyValueStore.KeyValueStore;
    const { day } = windowsOf(now);
    const readings = yield* Effect.forEach(
      groupsOf(registry, limits),
      (group) =>
        kv.get(dayKey(group.functions)).pipe(
          Effect.map((stored) => ({ ...group, used: countIn(stored, day) })),
          Effect.catch(() => Effect.succeed({ ...group, used: null }))
        ),
      { concurrency: 4 }
    );
    return {
      // The counter is shared. Only a known zero rules out use by an unqualified call.
      counts: readings.flatMap(({ qualified, unqualified, ...count }) => {
        const workers =
          count.used === 0
            ? qualified
            : [...new Set([...qualified, ...unqualified])];
        return workers.length === 0 ? [] : [{ ...count, workers }];
      }),
      observed_at: now.getTime(),
      resets_at: Date.parse(`${day}T00:00:00Z`) + 86_400_000,
    };
  });

export const dailyUsageLive = (registry: RegistryRef) =>
  implement(dailyUsage, () =>
    Effect.gen(function* usage() {
      if (!(yield* callerIs((worker) => worker === "connect"))) {
        return yield* Effect.fail(UsageUnavailable.make({ reason: "refused" }));
      }
      const registered = yield* Ref.get(registry);
      if (registered === undefined || !(yield* settings.loaded)) {
        return yield* Effect.fail(
          UsageUnavailable.make({ reason: "starting" })
        );
      }
      const { rateLimits } = yield* settings.get;
      const result = yield* dailyCounts(
        registered,
        rateLimits,
        new Date(yield* Clock.currentTimeMillis)
      );
      (yield* EvlogLogger).set({
        guard: { daily_limits: result.counts.length },
      });
      const worker = yield* IIIWorker;
      return {
        ...result,
        configuration_id: yield* settingsEntryId(worker.name),
      };
    })
  );
