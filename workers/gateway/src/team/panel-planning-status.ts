import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  currentPlanningStatus,
  PlanningStatusView,
} from "health-contract/planning-status";
import { planningStatus } from "health-contract/planning-status-source";
import { call, EvlogLogger, implement } from "iii-effect";
import { CallFailed } from "iii-effect/contract";

import {
  teamPlanningStatus,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "./panels-contract.ts";
import { TeamPool } from "./pending-sources.ts";

// Inspect the entire reply before a decoder can discard extra keys.
const source = {
  ...planningStatus,
  json: { ...planningStatus.json, output: Schema.toCodecJson(Schema.Unknown) },
};

export const teamPlanningStatusLive = implement(teamPlanningStatus, () =>
  Effect.gen(function* readPlanningStatus() {
    const pool = yield* (yield* TeamPool).current;
    (yield* EvlogLogger).set({
      team: { configured: pool.configured, source: source.id },
    });
    if (!pool.configured) {
      return yield* new TeamNotConfigured();
    }
    const answer = yield* call(source, {}).pipe(
      Effect.mapError(
        () =>
          new CallFailed({
            code: "PlanningStatusUnavailable",
            functionId: source.id,
            message: "Planning status is unavailable.",
          })
      )
    );
    const report = yield* Schema.decodeUnknownEffect(PlanningStatusView)(
      answer,
      { onExcessProperty: "error" }
    ).pipe(Effect.mapError(() => new UnexpectedTeamAnswer()));
    if (!currentPlanningStatus(report, yield* Clock.currentTimeMillis)) {
      return yield* new UnexpectedTeamAnswer();
    }
    return report;
  })
);
