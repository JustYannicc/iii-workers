import { dailyUsage } from "agent-guard/contracts";
import { Effect } from "effect";
import { call, failureName } from "iii-effect";

import type { Service } from "./contracts.ts";
import { serviceOwners } from "./service-owners.ts";

const DAILY_TIMEOUT = "2 seconds";

// A worker can register several services, and a rule can cover several workers.
// Keep a shared count whole. Only the service ids belong on the page.
export const dailyForServices = (known: readonly Service[]) =>
  Effect.gen(function* readDaily() {
    const { configuration_id, counts, observed_at, resets_at } = yield* call(
      dailyUsage,
      {},
      { timeout: DAILY_TIMEOUT }
    );
    const owner = yield* serviceOwners;
    const byWorker = new Map<string, string[]>();
    for (const { id } of known) {
      const worker = yield* owner(id);
      if (worker !== undefined) {
        const ids = byWorker.get(worker) ?? [];
        ids.push(id);
        byWorker.set(worker, ids);
      }
    }
    return {
      configuration_id,
      observed_at,
      resets_at,
      counts: counts.flatMap(({ workers, ...count }) => {
        const services = workers.flatMap(
          (worker) => byWorker.get(worker) ?? []
        );
        return services.length === 0 ? [] : [{ ...count, services }];
      }),
    };
  }).pipe(
    Effect.timeout(DAILY_TIMEOUT),
    // A missing or older guard must not take down the vendor readings.
    Effect.match({
      onFailure: (failed) => ({
        unavailable:
          failed._tag === "UsageUnavailable"
            ? failed.reason
            : failureName(failed),
      }),
      onSuccess: (daily) => daily,
    }),
    Effect.catchDefect(() => Effect.succeed({ unavailable: "defect" }))
  );
