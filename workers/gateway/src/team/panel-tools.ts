import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ToolsView } from "health-contract/tools";
import { call, EvlogLogger, implement } from "iii-effect";
import { CallFailed, defineFunction } from "iii-effect/contract";

import {
  teamTools,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "./panels-contract.ts";
import { TeamPool } from "./pending-sources.ts";

// Decode the complete answer below, before a struct can discard extra fields.
export const toolsSource = defineFunction({
  id: "ledger::tools::report",
  description: "Read the four closed weeks of released tool counts.",
  input: Schema.Struct({}),
  output: Schema.Unknown,
  error: Schema.TaggedStruct("ToolsUnavailable", {}),
  internal: true,
  readOnly: true,
});

export const teamToolsLive = implement(teamTools, () =>
  Effect.gen(function* readTools() {
    const pool = yield* (yield* TeamPool).current;
    (yield* EvlogLogger).set({
      team: { configured: pool.configured, source: toolsSource.id },
    });
    if (!pool.configured) {
      return yield* new TeamNotConfigured();
    }
    // Even the transport's error code is free text. Keep both it and the
    // source message out of the panel failure and its wide event.
    const answer = yield* call(toolsSource, {}).pipe(
      Effect.mapError(
        () =>
          new CallFailed({
            code: "ToolsUnavailable",
            functionId: toolsSource.id,
            message: "Weekly tool usage unavailable.",
          })
      )
    );
    return yield* Schema.decodeUnknownEffect(ToolsView)(answer, {
      onExcessProperty: "error",
    }).pipe(Effect.mapError(() => new UnexpectedTeamAnswer()));
  })
);
