// The host owns language, dictionary selection, clean-up and permissions.
// A provider sees ranked phrases and audio only.
import { Effect } from "effect";
import { nemoTail } from "iii-effect-adapters/nemo-transcription";
import { TranscriptionFailed } from "iii-effect-adapters/transcription-session";
import type { Session } from "iii-effect-adapters/transcription-session";

import { openOpus } from "./opus.ts";
import { livePass } from "./realtime.ts";
import { recognize } from "./recognition.ts";
import type { Endpoint } from "./recognition.ts";

export { endpoint } from "./recognition.ts";

export const openRecognizer =
  (
    final: Endpoint,
    live: Endpoint | undefined,
    hints: readonly string[]
  ): Session["open"] =>
  (request) =>
    Effect.gen(function* open() {
      const decodeOpus =
        request.format === "opus"
          ? yield* openOpus(request.sample_rate)
          : undefined;
      const pass =
        live === undefined ? undefined : yield* livePass(live, request, hints);
      // Each independently recognized window begins a new phrase. Preserve
      // that boundary when the session concatenates its committed segments.
      let separator = "";
      const finish = (pcm: Uint8Array) =>
        nemoTail(request, hints, pcm).pipe(
          Effect.flatMap((body) => recognize(final, body)),
          Effect.map((text) => (text === "" ? text : separator + text)),
          Effect.mapError(() => new TranscriptionFailed({ reason: "provider" }))
        );
      const recognizer = decodeOpus ? { decodeOpus, finish } : { finish };
      if (!pass) {
        return recognizer;
      }
      const push = (pcm: Uint8Array) =>
        pass(pcm).pipe(
          Effect.map((update) => {
            if (!update || !update.text.trim()) {
              return update;
            }
            const text = separator + update.text.trim();
            if ("through" in update) {
              separator = " ";
            }
            return { ...update, text };
          })
        );
      return { ...recognizer, push };
    });
