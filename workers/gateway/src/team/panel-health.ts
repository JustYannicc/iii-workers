// gateway::team::health: watch::status handed on to the page unchanged. The page may call only
// the gateway, so the gateway reads for it, adding nothing and keeping nothing.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { call, EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  StatusView,
  TeamNotConfigured,
  teamHealth,
  UnexpectedTeamAnswer,
} from "./panels-contract.ts";
import { TeamPool, watchStatus } from "./pending-sources.ts";

const asSent = Schema.toCodecJson(Schema.Unknown);

/**
 * The source's answer as it arrived, decoded by `shown` with no key it does not name: a source
 * that grows a field fails here instead of reaching the page, and a failure stays a failure.
 * Nothing is called unless the gateway serves a team pool.
 */
export const passThrough = <I, O, A>(
  source: FunctionSpec<I, O, never>,
  input: I,
  shown: Schema.Codec<A, unknown>
) =>
  Effect.gen(function* readSource() {
    const log = yield* EvlogLogger;
    const pool = yield* (yield* TeamPool).current;
    log.set({ team: { configured: pool.configured, source: source.id } });
    if (!pool.configured) {
      return yield* new TeamNotConfigured();
    }
    // The answer before any decoding, so nothing it holds is dropped unseen.
    const answer = yield* call(
      { ...source, json: { ...source.json, output: asSent } },
      input
    );
    return yield* Schema.decodeUnknownEffect(shown)(answer, {
      onExcessProperty: "error",
    }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          log.set({ team: { refused: "unexpected answer" } });
        })
      ),
      Effect.mapError(() => new UnexpectedTeamAnswer())
    );
  });

export const teamHealthLive = implement(teamHealth, () =>
  passThrough(watchStatus, {}, StatusView)
);
