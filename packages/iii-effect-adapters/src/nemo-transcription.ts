// NeMo-Speech.cpp v0.3.1 uses its own WebSocket protocol at
// /v1/audio/transcriptions/realtime. The loaded model belongs to the endpoint.
import { Buffer } from "node:buffer";

import { Effect } from "effect";

import { TranscriptionFailed } from "./transcription-session.ts";
import type { Session } from "./transcription-session.ts";

/** Already ranked, active dictionary entries for this language, most important last. */
export const nemoSessionUpdate = (
  request: Parameters<Session["open"]>[0],
  hints: readonly string[]
) => {
  if (
    hints.length > 50 ||
    hints.some((word) => !word.trim() || word.length > 100) ||
    (hints.join(", ").match(/./gsu)?.length ?? 0) > 600
  ) {
    return Effect.fail(new TranscriptionFailed({ reason: "limit" }));
  }
  const audio = {
    language: request.language,
    sample_rate: request.sample_rate,
  };
  const session =
    hints.length === 0
      ? audio
      : { ...audio, speech_contexts: [{ boost: 3, phrases: hints }] };
  return Effect.succeed({ session, type: "session.update" as const });
};

/** The file endpoint takes WAV, while the streaming endpoint takes headerless PCM16LE. */
export const nemoTail = (
  request: Parameters<Session["open"]>[0],
  hints: readonly string[],
  pcm: Uint8Array
) =>
  Effect.gen(function* tailUpload() {
    const { session } = yield* nemoSessionUpdate(request, hints);
    if (
      pcm.length === 0 ||
      pcm.length % 2 !== 0 ||
      pcm.length > request.sample_rate * 60
    ) {
      return yield* new TranscriptionFailed({ reason: "invalid_audio" });
    }
    const header = Buffer.alloc(44);
    header.write("RIFF");
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write("WAVEfmt ", 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(request.sample_rate, 24);
    header.writeUInt32LE(request.sample_rate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(pcm.length, 40);
    const body = new FormData();
    body.set(
      "file",
      new Blob([header, Uint8Array.from(pcm)], { type: "audio/wav" }),
      "tail.wav"
    );
    body.set("language", session.language);
    if ("speech_contexts" in session) {
      body.set("speech_contexts", JSON.stringify(session.speech_contexts));
    }
    return body;
  });
