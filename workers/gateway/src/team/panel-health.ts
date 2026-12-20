// gateway::team::health: watch::status's answer handed on to the page as the same value (the
// gateway re-encodes it in the contract's field order). The page may call only the gateway, so the
// gateway reads for it, adding nothing and keeping nothing.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { call, CallFailed, EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  StatusView,
  TeamNotConfigured,
  teamHealth,
  UnexpectedTeamAnswer,
} from "./panels-contract.ts";
import { TeamPool, watchStatus } from "./pending-sources.ts";

const asSent = Schema.toCodecJson(Schema.Unknown);

// What the page reads of a failed source: its kind, never its words, which could carry figures.
const SOURCE_FAILED = "The pool's health source did not answer";

/**
 * The source's answer as it arrived, decoded by `shown` with no key it does not name: a source
 * that grows a field, or sends a value the page may not show, fails here instead of reaching the
 * page. A failure stays a failure of the same code, under a fixed message. Nothing is called
 * unless the gateway serves a team pool.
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
    ).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          log.set({ team: { failed: failure.code } });
        })
      ),
      Effect.mapError(
        ({ code, functionId }) =>
          new CallFailed({ code, functionId, message: SOURCE_FAILED })
      )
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
