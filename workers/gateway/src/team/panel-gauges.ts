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

const unknownOption = (error: CallFailed | GaugeFailure) =>
  error instanceof CallFailed && error.code === "invalid_input";

export const teamGaugesLive = implement(teamGauges, (input) =>
  Effect.gen(function* projectedQuota() {
    const pool = yield* (yield* TeamPool).current;
    (yield* EvlogLogger).set({
      team: { configured: pool.configured, source: gauges.id },
    });
    if (!pool.configured) {
      return yield* new TeamNotConfigured();
    }
    const { severalRequests, ...asked } = input;
    const { gaps, ...before } = asked;
    const { largeRequests, ...earlier } = before;
    const { apart, ...known } = earlier;
    const { accounts, ...older } = known;
    const answer = yield* call(source, input).pipe(
      // A Watch version rejects an option it does not know before replay.
      Effect.catch((error) =>
        severalRequests === true && unknownOption(error)
          ? call(source, asked)
          : Effect.fail(error)
      ),
      Effect.catch((error) =>
        gaps === true && unknownOption(error)
          ? call(source, before)
          : Effect.fail(error)
      ),
      Effect.catch((error) =>
        largeRequests === true && unknownOption(error)
          ? call(source, earlier)
          : Effect.fail(error)
      ),
      Effect.catch((error) =>
        apart === true && unknownOption(error)
          ? call(source, known)
          : Effect.fail(error)
      ),
      Effect.catch((error) =>
        accounts === true && unknownOption(error)
          ? call(source, older)
          : Effect.fail(error)
      ),
      // One that only accepts {} rejects them all.
      Effect.catch((error) =>
        Object.keys(older).length > 0 && unknownOption(error)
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
