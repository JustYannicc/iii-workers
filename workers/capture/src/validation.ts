import { Schema } from "effect";

import { ItemSchema } from "./contracts.ts";
import type { Item } from "./contracts.ts";
import type { Recording } from "./spool.ts";

export const maxAudio = 256 * 1024 * 1024;
export const maxInline = 10 * 1024 * 1024;
export const validId = (id: string) =>
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u.test(id);

export const validItem = (value: unknown): value is Item =>
  Schema.is(ItemSchema)(value) &&
  Object.keys(value).length === 5 &&
  validId(value.id) &&
  Number.isSafeInteger(value.createdAt) &&
  value.createdAt > 0 &&
  value.createdAt <= 8_640_000_000_000_000 &&
  (value.audio === "wav" || value.text.trim().length > 0);

const frameSize = (bytes: Buffer, offset: number) => {
  const rate = bytes.readUInt32LE(offset + 4);
  const channels = bytes.readUInt16LE(offset + 2);
  const frame = channels * 2;
  if (
    bytes.readUInt16LE(offset) !== 1 ||
    channels < 1 ||
    channels > 2 ||
    rate < 8000 ||
    rate > 192_000 ||
    bytes.readUInt16LE(offset + 14) !== 16 ||
    bytes.readUInt16LE(offset + 12) !== frame ||
    bytes.readUInt32LE(offset + 8) !== rate * frame
  ) {
    return 0;
  }
  return frame;
};

const readAt = async (
  audio: Recording | Buffer,
  offset: number,
  length: number
) =>
  Buffer.isBuffer(audio)
    ? audio.subarray(offset, offset + length)
    : await audio.readAt(offset, length);

/** Where the walk over a WAV's chunks is. */
interface Walk {
  readonly chunks: number;
  readonly data: boolean;
  readonly frame: number;
  readonly offset: number;
}

const MAX_CHUNKS = 1024;

const walk = async (audio: Recording | Buffer, at: Walk): Promise<boolean> => {
  if (at.offset + 8 > audio.byteLength || at.chunks >= MAX_CHUNKS) {
    return at.data && at.offset === audio.byteLength;
  }
  const header = await readAt(audio, at.offset, 8);
  const name = header.toString("latin1", 0, 4);
  const size = header.readUInt32LE(4);
  const start = at.offset + 8;
  if (start + size > audio.byteLength) {
    return false;
  }
  const isFormat = name === "fmt ";
  if (isFormat && (size < 16 || at.frame !== 0)) {
    return false;
  }
  const frame = isFormat
    ? frameSize(await readAt(audio, start, 16), 0)
    : at.frame;
  if (isFormat && frame === 0) {
    return false;
  }
  const isData = name === "data";
  if (isData && (at.data || frame === 0 || size === 0 || size % frame !== 0)) {
    return false;
  }
  return await walk(audio, {
    chunks: at.chunks + 1,
    data: at.data || isData,
    frame,
    offset: start + size + (size % 2),
  });
};

/**
 * Whether `audio` is a 16-bit PCM WAV of whole frames. It walks the RIFF chunks, since encoders
 * may put optional metadata before the samples, reading only the chunks' headers and the format.
 */
export const validAudio = async (
  audio: Recording | Buffer
): Promise<boolean> => {
  if (audio.byteLength < 46 || audio.byteLength > maxAudio) {
    return false;
  }
  const head = await readAt(audio, 0, 12);
  if (
    head.toString("latin1", 0, 4) !== "RIFF" ||
    head.readUInt32LE(4) + 8 !== audio.byteLength ||
    head.toString("latin1", 8, 12) !== "WAVE"
  ) {
    return false;
  }
  return await walk(audio, { chunks: 0, data: false, frame: 0, offset: 12 });
};
