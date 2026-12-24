// The codes iii's speech providers put before an error's text. Stock voice finds the first
// `provider/<code>` in a failure and tells the person what it means; llm-router passes it on.
import { Effect } from "effect";

import { SherpaFailed } from "./contracts.ts";
import type { Reason } from "./contracts.ts";

/**
 * The other reasons have none. For a model that is not installed the nearest is
 * `provider/not_configured`, with which voice asks for a key, and this provider has none.
 */
const CODES: ReadonlyMap<Reason, string> = new Map<Reason, string>([
  ["engine_unavailable", "provider/upstream_transient"],
  ["invalid_audio", "provider/invalid_input"],
  ["no_text", "provider/invalid_input"],
  ["unknown_voice", "provider/voice_not_found"],
]);

/** For the functions llm-router calls: their failures start with iii's code, where one fits. */
export const withCodes = <A, E, R>(
  effect: Effect.Effect<A, E | SherpaFailed, R>
) =>
  effect.pipe(
    Effect.mapError((failure) => {
      if (!(failure instanceof SherpaFailed)) {
        return failure;
      }
      const code = CODES.get(failure.reason);
      return code === undefined
        ? failure
        : new SherpaFailed({
            message: `${code}: ${failure.message}`,
            model: failure.model,
            reason: failure.reason,
          });
    })
  );
