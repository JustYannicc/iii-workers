// The ids and counts a call puts on its wide event, under `google-photos`: never titles, file names or
// descriptions.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

export const note = (
  fields: Readonly<Record<string, string | number | boolean>>
) =>
  Effect.gen(function* noted() {
    const log = yield* EvlogLogger;
    log.set({ "google-photos": fields });
  });
