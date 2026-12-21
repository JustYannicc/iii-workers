import { Clock, Effect } from "effect";
import type { Duration } from "effect";
import type { Gauges } from "health-contract/gauges";
import { callerIs, EvlogLogger, implement } from "iii-effect";

import { GaugeFailure, gauges } from "./contracts.ts";
import type { WatchUnavailable } from "./failure.ts";
import { freshGauges } from "./gauge-projection.ts";

const unavailable = () => new GaugeFailure({ reason: "unavailable" });

export const gaugesLive = (
  read?: Effect.Effect<Gauges, WatchUnavailable>,
  deadline: Duration.Input = "20 seconds"
) => {
  let reading = false;
  return implement(gauges, () =>
    Effect.gen(function* readGauges() {
      const log = yield* EvlogLogger;
      if (!(yield* callerIs((worker) => worker === "gateway"))) {
        return yield* new GaugeFailure({ reason: "refused" });
      }
      if (!read) {
        return yield* unavailable();
      }
      const view = yield* Effect.acquireUseRelease(
        Effect.suspend(() => {
          if (reading) {
            return Effect.fail(new GaugeFailure({ reason: "busy" }));
          }
          reading = true;
          return Effect.void;
        }),
        () => read.pipe(Effect.timeout(deadline), Effect.mapError(unavailable)),
        () =>
          Effect.sync(() => {
            reading = false;
          })
      );
      log.set({ gauges: "ok" });
      return freshGauges(view, yield* Clock.currentTimeMillis);
    }).pipe(Effect.catchDefect(() => Effect.fail(unavailable())))
  );
};
