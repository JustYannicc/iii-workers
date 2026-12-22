// A minute of console reads counts once even with multiple tabs.
// The short series lives only in this worker. It never feeds the runway.
import { Clock, Context, Effect, Layer } from "effect";

import { directoryKey } from "./accounts.ts";
import { readSamples } from "./capacity-store.ts";
import type { Account } from "./contracts.ts";
import { makeDialMeters, personalPace } from "./personal-speed.ts";
import type { Sample } from "./personal-speed.ts";
import type { Instance } from "./settings.ts";

export class DialReadings extends Context.Service<
  DialReadings,
  {
    readings: Map<string, readonly Sample[]>;
    meters: ReturnType<typeof makeDialMeters>;
  }
>()("gateway/DialReadings") {
  static readonly layer = Layer.sync(DialReadings, () => ({
    readings: new Map(),
    meters: makeDialMeters(),
  }));
}

export const speedsFor = (
  instance: Instance,
  accounts: readonly (typeof Account.Type)[],
  at: number
) =>
  Effect.gen(function* readSpeeds() {
    const now = yield* Clock.currentTimeMillis;
    const { readings, meters } = yield* DialReadings;
    const key = directoryKey(instance);
    const recent = readings.get(key) ?? [];
    const latest = recent.at(-1);
    if (at > now || now - at >= 600_000 || (latest && at < latest.at)) {
      return;
    }
    const row = { at, meters: meters(accounts, key) };
    const duplicate = latest !== undefined && at - latest.at < 45_000;
    const next = [...(duplicate ? recent.slice(0, -1) : recent.slice(-5)), row];
    if (!duplicate) {
      readings.set(key, next);
    }
    const prior =
      next.length < 6
        ? []
        : yield* readSamples(instance.name).pipe(
            Effect.timeout("1 second"),
            Effect.orElseSucceed(() => [])
          );
    const { speeds, learningSpeed } = personalPace(next, prior, now);
    return {
      ...(speeds.length > 0 && { speeds }),
      ...(learningSpeed.length > 0 && { learningSpeed }),
    };
  });
