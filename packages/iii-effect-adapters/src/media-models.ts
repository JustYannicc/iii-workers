// `effect/ai`'s `EmbeddingModel` and `TranscriptionModel` on iii's `llm-router`: `router::embed`
// and `router::transcribe`, so the engine picks the provider and holds the key.
/**
 * Built on `effect/ai`, which Effect 4.2.1 marks `@stability unstable`.
 *
 * @module
 */
import { Duration, Effect, Layer } from "effect";
import { AiError, EmbeddingModel, TranscriptionModel } from "effect/ai";
import { Base64 } from "effect/encoding";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  EMBED_TIMEOUT,
  embed,
  fromCallFailed,
  given,
  transcribe,
  TRANSCRIBE_TIMEOUT,
} from "./router-wire.ts";

/** Which model the router uses; its first embedding or speech provider when absent. */
export interface MediaOptions {
  readonly model?: string | undefined;
  readonly provider?: string | undefined;
}

const pick = (options: MediaOptions) => ({
  ...(given(options.model) ? { model: options.model } : {}),
  ...(given(options.provider) ? { provider: options.provider } : {}),
});

/**
 * `EmbeddingModel` over `router::embed`. Requests made together go as one batch. The vectors come
 * from whichever model the router answered with: name `model` so they stay in one space.
 */
export const embeddingLayer = (
  options: MediaOptions = {}
): Layer.Layer<EmbeddingModel.EmbeddingModel, never, IIIWorker> =>
  Layer.effect(
    EmbeddingModel.EmbeddingModel,
    Effect.flatMap(Effect.context<IIIWorker>(), (worker) =>
      EmbeddingModel.make({
        embedMany: ({ inputs }) =>
          call(
            embed,
            { input: [...inputs], ...pick(options) },
            { timeout: EMBED_TIMEOUT }
          ).pipe(
            Effect.map((answer) => ({
              results: answer.embeddings.map((vector) => [...vector]),
              usage: { inputTokens: undefined },
            })),
            Effect.mapError((failed) => fromCallFailed("embedMany", failed)),
            Effect.provide(worker)
          ),
      })
    )
  );

const audioOf = (
  data: string | Uint8Array | URL
): Effect.Effect<string, AiError.AiError> => {
  if (data instanceof Uint8Array) {
    return Effect.succeed(Base64.encode(data));
  }
  if (data instanceof URL || /^https?:/u.test(data)) {
    return Effect.fail(
      AiError.make({
        method: "transcribe",
        module: "IiiTranscriptionModel",
        reason: new AiError.InvalidUserInputError({
          description:
            "the router takes audio bytes, not a URL: fetch it first",
        }),
      })
    );
  }
  return Effect.succeed(data.replace(/^data:[^;,]*;base64,/u, ""));
};

interface RouterSegment {
  readonly text: string;
  readonly start_secs?: number | null;
  readonly end_secs?: number | null;
}

// Effect's `Segment` needs both times; the router's are optional. A segment
// without them is left out (the whole text is in `text`).
const segmentsOf = (segments: readonly RouterSegment[] | null | undefined) => {
  const timed = (segments ?? []).flatMap((segment) =>
    typeof segment.start_secs === "number" &&
    typeof segment.end_secs === "number"
      ? [
          {
            end: Duration.seconds(segment.end_secs),
            start: Duration.seconds(segment.start_secs),
            text: segment.text,
          },
        ]
      : []
  );
  return timed.length > 0 ? { segments: timed } : {};
};

/** `TranscriptionModel` over `router::transcribe`. No live transcription: the router has none. */
export const transcriptionLayer = (
  options: MediaOptions = {}
): Layer.Layer<TranscriptionModel.TranscriptionModel, never, IIIWorker> =>
  Layer.effect(
    TranscriptionModel.TranscriptionModel,
    Effect.flatMap(Effect.context<IIIWorker>(), (worker) =>
      TranscriptionModel.make({
        transcribe: ({ audio, language }) =>
          audioOf(audio.data).pipe(
            Effect.flatMap((audioBase64) =>
              call(
                transcribe,
                {
                  audio_base64: audioBase64,
                  mime: audio.mediaType,
                  ...(given(language) ? { language } : {}),
                  ...pick(options),
                },
                { timeout: TRANSCRIBE_TIMEOUT }
              ).pipe(
                Effect.mapError((failed) =>
                  fromCallFailed("transcribe", failed)
                )
              )
            ),
            Effect.map((answer) => ({
              text: answer.text,
              ...(given(answer.language) ? { language: answer.language } : {}),
              ...(typeof answer.duration_secs === "number"
                ? { duration: Duration.seconds(answer.duration_secs) }
                : {}),
              ...segmentsOf(answer.segments),
              metadata: {
                iii: { model: answer.model, provider: answer.provider },
              },
            })),
            Effect.provide(worker)
          ),
      })
    )
  );
