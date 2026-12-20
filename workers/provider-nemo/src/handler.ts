import { Effect, Option, Semaphore } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { nemoTail } from "iii-effect-adapters/nemo-transcription";

import { transcribe, RecognitionFailed } from "./contracts.ts";
import { recognize } from "./recognition.ts";
import type { Endpoint } from "./recognition.ts";
import { recording } from "./recording.ts";

export const transcribeLive = (server: Endpoint | undefined) => {
  const capacity = Semaphore.makeUnsafe(1);
  return implement(transcribe, (input) =>
    Effect.gen(function* transcribeWave() {
      const log = yield* EvlogLogger;
      if (!server) {
        return yield* new RecognitionFailed({ reason: "unavailable" });
      }
      if ((input.model ?? server.model) !== server.model) {
        return yield* new RecognitionFailed({ reason: "unknown_model" });
      }
      const language = input.language?.toLowerCase().split("-")[0];
      if (language !== undefined && language !== "en" && language !== "de") {
        return yield* new RecognitionFailed({ reason: "unsupported_language" });
      }
      if (
        (input.mime ?? "audio/wav") !== "audio/wav" ||
        (input.prompt?.length ?? 0) > 600
      ) {
        return yield* new RecognitionFailed({ reason: "invalid_audio" });
      }
      const { pcm, rate } = yield* recording(input.audio_base64);
      const duration = pcm.length / (rate * 2);
      log.set({ audio: { sample_rate: rate, samples: pcm.length / 2 } });
      const body = yield* nemoTail(
        { format: "pcm16", language: language ?? "en", sample_rate: rate },
        [],
        pcm
      ).pipe(
        Effect.mapError(
          () => new RecognitionFailed({ reason: "invalid_audio" })
        )
      );
      if (!language) {
        body.delete("language");
      }
      if (input.prompt !== undefined && input.prompt !== null) {
        body.set("prompt", input.prompt);
      }
      const result = yield* recognize(server, body).pipe(
        capacity.withPermitsIfAvailable(1)
      );
      if (Option.isNone(result)) {
        return yield* new RecognitionFailed({ reason: "busy" });
      }
      return {
        duration_secs: duration,
        model: server.model,
        text: result.value,
      };
    })
  );
};
