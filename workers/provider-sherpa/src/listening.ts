// Which installed model turns speech into text, for a recording and for speech that is still said.
import { Effect } from "effect";

import { SherpaFailed } from "./contracts.ts";
import { Models } from "./store.ts";

/** The speech-to-text model `wanted`, or the first one installed. */
export const listener = (wanted: string | null | undefined) =>
  Effect.gen(function* chooseListener() {
    const models = yield* Models;
    const installed =
      wanted === undefined || wanted === null
        ? (yield* models.all).find((one) => one.entry.family === "parakeet")
        : yield* models.installed(wanted);
    if (installed === undefined) {
      return yield* new SherpaFailed({
        message:
          "No speech-to-text model is installed: provider::sherpa::models::list with family parakeet lists them",
        model: null,
        reason: "not_installed",
      });
    }
    if (installed.entry.family !== "parakeet") {
      const model = installed.entry.id;
      return yield* new SherpaFailed({
        message: `${model} speaks: use router::speak`,
        model,
        reason: "unknown_model",
      });
    }
    return installed;
  });
