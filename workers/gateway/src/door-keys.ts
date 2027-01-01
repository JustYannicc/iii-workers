// The keys the front door shows at a door in front of a proxy (GATEWAY_INSTANCES, `trafficSecret`).
import { Effect, Redacted, Schedule } from "effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import type { Destinations } from "./destinations.ts";
import { HistoryIdSecretName } from "./environment.ts";

/** The secrets worker may start after this one, and a key may be entered later. */
const AGAIN = "5 seconds";

/**
 * Each instance's key, read in the background until it is there. A new value counts after a restart.
 * Without it the front door refuses that instance's traffic (`waiting`), and never sends it on bare.
 */
export const doorKeys = (allowed: Destinations) =>
  Effect.gen(function* readDoorKeys() {
    const keys = new Map<string, string>();
    const local = yield* HistoryIdSecretName;
    for (const [instance, { trafficSecret }] of allowed) {
      if (trafficSecret !== undefined && trafficSecret !== local) {
        yield* resolveSecret(`secret://${trafficSecret}`).pipe(
          Effect.map((found) => Redacted.value(found).trim()),
          Effect.filterOrFail((key) => key !== ""),
          Effect.tapError(() =>
            Effect.logWarning(
              "the key of the proxy's door can't be read yet; model requests are refused until it is there"
            ).pipe(Effect.annotateLogs({ code: "door_key_missing", instance }))
          ),
          Effect.retry(Schedule.spaced(AGAIN)),
          Effect.map((key) => keys.set(instance, key)),
          Effect.forkScoped
        );
      }
    }
    return {
      of: (instance: string) => keys.get(instance),
      waiting: (instance: string) =>
        allowed.get(instance)?.trafficSecret !== undefined &&
        !keys.has(instance),
    };
  });
