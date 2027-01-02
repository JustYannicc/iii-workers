import { Schema } from "effect";

import { ItemSchema } from "./contracts.ts";
import type { Item } from "./contracts.ts";
import type { Recording } from "./spool.ts";

export const maxAudio = 256 * 1024 * 1024;
/** UTF-16 code units of text marked in another app. */
export const maxQuote = 100_000;
/** Bytes of UTF-8 that a phone may share at once, its text and its marked text together. */
export const maxShared = 64 * 1024;
/** How many pictures a capture can have, and how large one is at most. */
const maxPictures = 1;
export const maxPicture = 8 * 1024 * 1024;
export const maxInline = 10 * 1024 * 1024;
export const validId = (id: string) =>
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u.test(id);

const validPictures = (pictures: Item["pictures"]) =>
  pictures === undefined ||
  (pictures.length >= 1 &&
    pictures.length <= maxPictures &&
    pictures.every(
      ({ bytes, sha256 }) => bytes > 0 && /^[\da-f]{64}$/u.test(sha256)
    ));

export const validItem = (value: unknown): value is Item =>
  Schema.is(ItemSchema)(value) &&
  Object.keys(value).length ===
    5 +
      Number(value.quote !== undefined) +
      Number(value.pictures !== undefined) &&
  validPictures(value.pictures) &&
  (value.quote === undefined ||
    (value.quote.trim().length > 0 && value.quote.length <= maxQuote)) &&
  validId(value.id) &&
  Number.isSafeInteger(value.createdAt) &&
  value.createdAt > 0 &&
  value.createdAt <= 8_640_000_000_000_000 &&
  (value.audio === "wav" ||
    value.quote !== undefined ||
    value.pictures !== undefined ||
    value.text.trim().length > 0);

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
  /** The length in seconds, once the samples were found. */
  readonly seconds: number | undefined;
  readonly frame: number;
  readonly offset: number;
  readonly rate: number;
}

const MAX_CHUNKS = 1024;

const walk = async (
  audio: Recording | Buffer,
  at: Walk
): Promise<number | undefined> => {
  if (at.offset + 8 > audio.byteLength || at.chunks >= MAX_CHUNKS) {
    return at.offset === audio.byteLength ? at.seconds : undefined;
  }
  const header = await readAt(audio, at.offset, 8);
  const name = header.toString("latin1", 0, 4);
  const size = header.readUInt32LE(4);
  const start = at.offset + 8;
  if (start + size > audio.byteLength) {
    return undefined;
  }
  const isFormat = name === "fmt ";
  if (isFormat && (size < 16 || at.frame !== 0)) {
    return undefined;
  }
  const format = isFormat ? await readAt(audio, start, 16) : undefined;
  const frame = format ? frameSize(format, 0) : at.frame;
  const rate = format ? format.readUInt32LE(4) : at.rate;
  if (isFormat && frame === 0) {
    return undefined;
  }
  const isData = name === "data";
  if (
    isData &&
    (at.seconds !== undefined ||
      frame === 0 ||
      size === 0 ||
      size % frame !== 0)
  ) {
    return undefined;
  }
  return await walk(audio, {
    chunks: at.chunks + 1,
    rate,
    seconds: isData ? size / frame / rate : at.seconds,
    frame,
    offset: start + size + (size % 2),
  });
};

/**
 * How long `audio` is, when it is a 16-bit PCM WAV of whole frames. It walks the RIFF chunks, since encoders
 * may put optional metadata before the samples, reading only the chunks' headers and the format.
 */
export const audioSeconds = async (
  audio: Recording | Buffer
): Promise<number | undefined> => {
  if (audio.byteLength < 46 || audio.byteLength > maxAudio) {
    return undefined;
  }
  const head = await readAt(audio, 0, 12);
  if (
    head.toString("latin1", 0, 4) !== "RIFF" ||
    head.readUInt32LE(4) + 8 !== audio.byteLength ||
    head.toString("latin1", 8, 12) !== "WAVE"
  ) {
    return undefined;
  }
  return await walk(audio, {
    chunks: 0,
    frame: 0,
    offset: 12,
    rate: 0,
    seconds: undefined,
  });
};

export const validAudio = async (audio: Recording | Buffer) =>
  (await audioSeconds(audio)) !== undefined;
