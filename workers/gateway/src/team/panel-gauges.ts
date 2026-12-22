import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { GaugeFailure, gauges } from "health-contract/gauge-source";
import { forGaugeReader, GaugeView } from "health-contract/gauges";
import { call, EvlogLogger, implement } from "iii-effect";
import { CallFailed } from "iii-effect/contract";

import { TeamPool } from "../team-pool.ts";
import {
  GaugeRetry,
  teamGauges,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "./panels-contract.ts";

// Read the original wire answer so a struct cannot silently drop an
// unexpected field. The page gets the complete checked view or no figures.
const source = {
  ...gauges,
  json: { ...gauges.json, output: Schema.toCodecJson(Schema.Unknown) },
};

export const teamGaugesLive = implement(teamGauges, (input) =>
  Effect.gen(function* projectedQuota() {
    const pool = yield* (yield* TeamPool).current;
    (yield* EvlogLogger).set({
      team: { configured: pool.configured, source: gauges.id },
    });
    if (!pool.configured) {
      return yield* new TeamNotConfigured();
    }
    const answer = yield* call(source, input).pipe(
      // A Watch version that only accepts {} rejects the option before replay.
      Effect.catch((error) =>
        (input.bounds === true ||
          input.live === true ||
          input.speed === true ||
          input.subscriptions === true) &&
        error instanceof CallFailed &&
        error.code === "invalid_input"
          ? call(source, {})
          : Effect.fail(error)
      ),
      Effect.mapError((failure) => {
        if (
          failure instanceof GaugeFailure &&
          (failure.reason === "busy" || failure.reason === "timeout")
        ) {
          return new GaugeRetry({ reason: failure.reason });
        }
        return new CallFailed({
          code: "GaugeFailure",
          functionId: gauges.id,
          message: "Pool capacity unavailable.",
        });
      })
    );
    return yield* Schema.decodeUnknownEffect(GaugeView)(answer, {
      onExcessProperty: "error",
    }).pipe(
      Effect.mapError(() => new UnexpectedTeamAnswer()),
      Effect.map((view) => forGaugeReader(view, input))
    );
  })
);
