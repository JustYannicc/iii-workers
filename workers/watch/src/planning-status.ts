import { Clock, Effect } from "effect";
import { currentPlanningStatus } from "health-contract/planning-status";
import type { PlanningReport } from "health-contract/planning-status";
import { callerIs, EvlogLogger, implement } from "iii-effect";

import { planningStatus, PlanningStatusFailure } from "./contracts.ts";

const unavailable = () => new PlanningStatusFailure({ reason: "unavailable" });

export const planningStatusLive = <R = never>(
  read?: Effect.Effect<PlanningReport | undefined, unknown, R>
) =>
  implement(planningStatus, () =>
    Effect.gen(function* readPlanningStatus() {
      if (!(yield* callerIs((worker) => worker === "gateway"))) {
        return yield* new PlanningStatusFailure({ reason: "refused" });
      }
      if (!read) {
        return yield* unavailable();
      }
      const report = yield* read.pipe(
        Effect.timeout("5 seconds"),
        Effect.mapError(unavailable)
      );
      if (
        !report ||
        !currentPlanningStatus(report, yield* Clock.currentTimeMillis)
      ) {
        return yield* unavailable();
      }
      (yield* EvlogLogger).set({ planningStatus: "ok" });
      return report;
    }).pipe(Effect.catchDefect(() => Effect.fail(unavailable())))
  );
