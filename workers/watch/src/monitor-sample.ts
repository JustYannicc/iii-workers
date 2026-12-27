import { Clock, Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { isInvalidCapture } from "./failure.ts";
import { authorizedInventory } from "./inventory-head.ts";
import { inventoryKnown, unverifiedReadings } from "./monitor-readings.ts";
import type { Monitor } from "./monitor.ts";
import { latestForMonitor } from "./queries.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import { scopeOf } from "./scheduled-inventory.ts";

// The cheap capacity check also runs when a previous plan is still busy.
export const sampleCapacity = (config: Monitor, now: number) =>
  Effect.gen(function* sample() {
    // Only the file the inventory head names may count. A restored or
    // superseded file holds its providers like a missing one.
    const input = config.inventory
      ? yield* authorizedInventory(yield* config.inventory)
      : undefined;
    const expected = scopeOf(input);
    // Readiness and inventory may have waited past the next minute.
    const through = now;
    const {
      between,
      status,
      routes,
      inventory,
      current,
      planningWarning,
      planningInventory,
      short,
      unconfirmed,
      writerSilent,
    } = yield* latestForMonitor(input, "scheduled", through).pipe(
      Effect.tapError((error) =>
        isInvalidCapture(error)
          ? EvlogLogger.pipe(
              Effect.tap((log) =>
                Effect.sync(() => {
                  log.set({ planningFailure: "invalid_watch_capture" });
                })
              )
            )
          : Effect.void
      )
    );
    const cutoff = { through, capture: status.asOf };
    const missing =
      status.providers.length === 0 ||
      status.asOf === null ||
      now - status.asOf >= DEFAULT_MAX_SAMPLE_GAP_MS;

    const healthy =
      !missing &&
      inventoryKnown(status, expected) &&
      !status.providers.some(
        (p) =>
          p.state === "exhausted" ||
          (p.state === "disconnected" && p.withdrawn !== "all") ||
          (p.state === "stale" &&
            (writerSilent || !unconfirmed.has(p.provider)))
      ) &&
      (!expected ||
        expected.size === 0 ||
        unverifiedReadings(current, input, yield* Clock.currentTimeMillis)
          .size === 0);
    return {
      between,
      status,
      planningWarning,
      planningInventory: {
        ...planningInventory,
        complete:
          planningInventory.complete && inventoryKnown(status, expected),
      },
      short,
      unconfirmed,
      writerSilent,
      routes,
      inventory,
      current,
      input,
      expected,
      missing,
      cutoff,
      healthy,
    };
  });
