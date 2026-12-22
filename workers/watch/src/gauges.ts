import { Clock, Effect } from "effect";
import type { Duration } from "effect";
import { forGaugeReader } from "health-contract/gauges";
import type { Gauges } from "health-contract/gauges";
import { callerIs, EvlogLogger, implement } from "iii-effect";

import { GaugeFailure, gauges } from "./contracts.ts";
import type { WatchUnavailable } from "./failure.ts";
import { freshGauges } from "./gauge-projection.ts";
import { PlanTimeout } from "./planning-inputs.ts";
import { readSlot } from "./read-slot.ts";

const unavailable = () => new GaugeFailure({ reason: "unavailable" });

export const gaugesLive = <R = never>(
  read?: Effect.Effect<Gauges, WatchUnavailable | PlanTimeout>,
  deadline: Duration.Input = "20 seconds",
  slot = readSlot(),
  live?: Effect.Effect<Gauges, GaugeFailure, R>
) =>
  implement(gauges, (input) =>
    Effect.gen(function* readGauges() {
      const log = yield* EvlogLogger;
      if (!(yield* callerIs((worker) => worker === "gateway"))) {
        return yield* new GaugeFailure({ reason: "refused" });
      }
      if (!read) {
        return yield* unavailable();
      }
      const ordinary = slot.page(
        read.pipe(
          Effect.timeoutOrElse({
            duration: deadline,
            orElse: () => Effect.fail(new PlanTimeout()),
          }),
          Effect.mapError((failure) =>
            failure instanceof PlanTimeout
              ? new GaugeFailure({ reason: "timeout" })
              : unavailable()
          )
        ),
        new GaugeFailure({ reason: "busy" })
      );
      const view = yield* input.live === true && live
        ? live.pipe(
            Effect.timeoutOrElse({
              duration: deadline,
              orElse: () =>
                Effect.fail(new GaugeFailure({ reason: "timeout" })),
            })
          )
        : ordinary;
      log.set({ gauges: "ok" });
      return forGaugeReader(
        freshGauges(view, yield* Clock.currentTimeMillis),
        input
      );
    }).pipe(Effect.catchDefect(() => Effect.fail(unavailable())))
  );
