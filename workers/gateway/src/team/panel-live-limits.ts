import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { LiveLimitsView } from "health-contract/live-limits";
import { liveLimits } from "health-contract/live-limits-source";
import { call, EvlogLogger, implement } from "iii-effect";
import { CallFailed } from "iii-effect/contract";

import { TeamPool } from "../team-pool.ts";
import {
  teamLiveLimits,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "./panels-contract.ts";

// Check the original wire answer before a struct can discard extra keys.
// Keep even a transport's free-text failure code off the wide event.
const source = {
  ...liveLimits,
  json: { ...liveLimits.json, output: Schema.toCodecJson(Schema.Unknown) },
};

export const teamLimitsLive = implement(teamLiveLimits, () =>
  Effect.gen(function* readLiveLimits() {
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
            code: "LiveLimitsUnavailable",
            functionId: source.id,
            message: "Subscription limits are unavailable.",
          })
      )
    );
    return yield* Schema.decodeUnknownEffect(LiveLimitsView)(answer, {
      onExcessProperty: "error",
    }).pipe(Effect.mapError(() => new UnexpectedTeamAnswer()));
  })
);
