// As in capture, accept a single 16-bit PCM stream and walk padded RIFF chunks.
// Leave the source's metadata behind, including any unrelated text and pictures.
import { Effect } from "effect";

import { ClipFailed } from "./clip-contract.ts";
import type { Span } from "./clip-contract.ts";

const formatAt = (bytes: Buffer, at: number) => {
  const rate = bytes.readUInt32LE(at + 4);
  const channels = bytes.readUInt16LE(at + 2);
  const frame = channels * 2;
  if (
    bytes.readUInt16LE(at) !== 1 ||
    channels < 1 ||
    channels > 2 ||
    rate < 8000 ||
    rate > 192_000 ||
    bytes.readUInt16LE(at + 14) !== 16 ||
    bytes.readUInt16LE(at + 12) !== frame ||
    bytes.readUInt32LE(at + 8) !== rate * frame
  ) {
    return;
  }
  return { rate, frame, format: bytes.subarray(at, at + 16) };
};

const pcm = (bytes: Buffer) => {
  if (
    bytes.length < 46 ||
    bytes.toString("latin1", 0, 4) !== "RIFF" ||
    bytes.readUInt32LE(4) + 8 !== bytes.length ||
    bytes.toString("latin1", 8, 12) !== "WAVE"
  ) {
    return;
  }
  let header: ReturnType<typeof formatAt>;
  let samples: Buffer | undefined;
  let at = 12;
  while (at + 8 <= bytes.length) {
    const name = bytes.toString("latin1", at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    at += 8;
    if (at + size > bytes.length) {
      return;
    }
    if (name === "fmt ") {
      if (header || size < 16) {
        return;
      }
      header = formatAt(bytes, at);
      if (!header) {
        return;
      }
    }
    if (name === "data") {
      if (!header || samples || size === 0 || size % header.frame !== 0) {
        return;
      }
      samples = bytes.subarray(at, at + size);
    }
    at += size + (size % 2);
  }
  return header && samples && at === bytes.length
    ? { ...header, samples }
    : undefined;
};

// Round both boundaries up to the first frame at or after the requested time.
// Keep the original clock when recutting a buffer, even at 44.1 kHz.
export const sliceWave = (
  bytes: Buffer,
  origin: number,
  window: Span,
  kept?: Span
) =>
  Effect.gen(function* slicePcm() {
    const wave = pcm(bytes);
    if (!wave) {
      return yield* new ClipFailed({ reason: "invalid_audio" });
    }
    const { rate, frame, format, samples } = wave;
    const position = (ms: number) => Math.ceil(((ms - origin) * rate) / 1000);
    const first = position(kept?.start_ms ?? origin);
    const start = (position(window.start_ms) - first) * frame;
    const end = (position(window.end_ms) - first) * frame;
    if (kept && (position(kept.end_ms) - first) * frame !== samples.length) {
      return yield* new ClipFailed({ reason: "damaged_clip" });
    }
    if (start < 0 || start >= end || end > samples.length) {
      return yield* new ClipFailed({ reason: "outside_recording" });
    }
    if (kept && start === 0 && end === samples.length) {
      return bytes;
    }
    const header = Buffer.alloc(44);
    header.write("RIFF");
    header.writeUInt32LE(36 + end - start, 4);
    header.write("WAVEfmt ", 8);
    header.writeUInt32LE(16, 16);
    format.copy(header, 20);
    header.write("data", 36);
    header.writeUInt32LE(end - start, 40);
    return Buffer.concat([header, samples.subarray(start, end)]);
  });
