import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ClaudeWeeksView } from "health-contract/claude-weeks";
import { claudeWeeks } from "health-contract/claude-weeks-source";
import { call, EvlogLogger, implement } from "iii-effect";
import { CallFailed } from "iii-effect/contract";

import {
  teamClaudeWeeks,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "./panels-contract.ts";
import { TeamPool } from "./pending-sources.ts";

// Check the original wire answer before a struct can discard extra keys.
// Keep even a transport's free-text failure code off the wide event.
const source = {
  ...claudeWeeks,
  json: { ...claudeWeeks.json, output: Schema.toCodecJson(Schema.Unknown) },
};

export const teamClaudeWeeksLive = implement(teamClaudeWeeks, () =>
  Effect.gen(function* readClaudeWeeks() {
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
            code: "ClaudeWeeksUnavailable",
            functionId: source.id,
            message: "Claude weekly limits are unavailable.",
          })
      )
    );
    return yield* Schema.decodeUnknownEffect(ClaudeWeeksView)(answer, {
      onExcessProperty: "error",
    }).pipe(Effect.mapError(() => new UnexpectedTeamAnswer()));
  })
);
