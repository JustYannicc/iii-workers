// The provider accepts the WAV files the session adapter writes, and drops any
// ancillary chunks before sending a recording to the recognizer.
import { Buffer } from "node:buffer";

import { Effect, Result } from "effect";
import { Base64 } from "effect/encoding";

import { RecognitionFailed } from "./contracts.ts";

const invalid = () => new RecognitionFailed({ reason: "invalid_audio" });
const MAX_WAV_BYTES = 24_000 * 2 * 30 + 65_536;

const sampleRate = (chunk: Buffer) =>
  Effect.gen(function* readFormat() {
    if (
      chunk.length < 16 ||
      chunk.readUInt16LE(0) !== 1 ||
      chunk.readUInt16LE(2) !== 1 ||
      chunk.readUInt16LE(12) !== 2 ||
      chunk.readUInt16LE(14) !== 16
    ) {
      return yield* invalid();
    }
    const hz = chunk.readUInt32LE(4);
    if ((hz !== 16_000 && hz !== 24_000) || chunk.readUInt32LE(8) !== hz * 2) {
      return yield* invalid();
    }
    return hz;
  });

export const recording = (encoded: string) =>
  Effect.gen(function* readWave() {
    if (encoded.length > Math.ceil(MAX_WAV_BYTES / 3) * 4) {
      return yield* invalid();
    }
    const bytes = Base64.decode(encoded);
    if (Result.isFailure(bytes) || Base64.encode(bytes.success) !== encoded) {
      return yield* invalid();
    }
    const wav = Buffer.from(bytes.success);
    if (
      wav.length < 44 ||
      wav.toString("latin1", 0, 4) !== "RIFF" ||
      wav.readUInt32LE(4) !== wav.length - 8 ||
      wav.toString("latin1", 8, 12) !== "WAVE"
    ) {
      return yield* invalid();
    }
    let rate: 16_000 | 24_000 | undefined;
    let audio: { pcm: Buffer; rate: 16_000 | 24_000 } | undefined;
    for (let start = 12; start < wav.length;) {
      if (start + 8 > wav.length) {
        return yield* invalid();
      }
      const kind = wav.toString("latin1", start, start + 4);
      const size = wav.readUInt32LE(start + 4);
      const body = start + 8;
      start = body + size + (size % 2);
      if (start > wav.length) {
        return yield* invalid();
      }
      if (kind === "fmt ") {
        if (rate !== undefined) {
          return yield* invalid();
        }
        rate = yield* sampleRate(wav.subarray(body, body + size));
      }
      if (kind === "data") {
        if (!rate || audio || !size || size % 2 !== 0 || size > 30 * rate * 2) {
          return yield* invalid();
        }
        audio = { pcm: wav.subarray(body, body + size), rate };
      }
    }
    if (audio === undefined) {
      return yield* invalid();
    }
    return audio;
  });
