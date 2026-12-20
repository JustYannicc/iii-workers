// provider::edge::voices: Edge's list as the router's voice rows, narrowed to a language.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { MODEL_ID, voices } from "./contracts.ts";
import { settings } from "./settings.ts";
import { speaks, Voices } from "./voices.ts";

export const voicesLive = implement(voices, (input) =>
  Effect.gen(function* listVoices() {
    const log = yield* EvlogLogger;
    const language = input.language?.trim() ?? "";
    log.set({ voices: { language, model: input.model ?? undefined } });
    const model = input.model?.trim() ?? "";
    // Another model's voices: this provider has none.
    if (model !== "" && model !== MODEL_ID) {
      return { voices: [] };
    }
    const current = yield* settings.get;
    const rows = yield* (yield* Voices).list(current.voiceListHours);
    const matching =
      language === "" ? rows : rows.filter((row) => speaks(row, language));
    log.set({ voices: { count: matching.length } });
    return { voices: matching };
  })
);
