import { Schema } from "effect";

import { ItemSchema } from "./contracts.ts";
import type { Item } from "./contracts.ts";

export const maxAudio = 256 * 1024 * 1024;
export const maxInline = 10 * 1024 * 1024;
export const maxText = 1024 * 1024;
export const validId = (id: string) =>
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u.test(id);

export const validItem = (value: unknown): value is Item =>
  Schema.is(ItemSchema)(value) &&
  Object.keys(value).length === 5 &&
  validId(value.id) &&
  Number.isSafeInteger(value.createdAt) &&
  value.createdAt > 0 &&
  value.createdAt <= 8_640_000_000_000_000 &&
  Buffer.byteLength(value.text) <= maxText &&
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

// Walk the RIFF chunks because encoders may put optional metadata before the samples.
export const validAudio = (bytes: Buffer) => {
  if (
    bytes.length < 46 ||
    bytes.length > maxAudio ||
    bytes.toString("latin1", 0, 4) !== "RIFF" ||
    bytes.readUInt32LE(4) + 8 !== bytes.length ||
    bytes.toString("latin1", 8, 12) !== "WAVE"
  ) {
    return false;
  }
  let frame = 0;
  let data = false;
  let offset = 12;
  for (
    let chunks = 0;
    offset + 8 <= bytes.length && chunks < 1024;
    chunks += 1
  ) {
    const name = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    offset += 8;
    if (offset + size > bytes.length) {
      return false;
    }
    if (name === "fmt ") {
      if (size < 16 || frame !== 0) {
        return false;
      }
      frame = frameSize(bytes, offset);
      if (frame === 0) {
        return false;
      }
    }
    if (name === "data") {
      if (data || frame === 0 || size === 0 || size % frame !== 0) {
        return false;
      }
      data = true;
    }
    offset += size + (size % 2);
  }
  return data && offset === bytes.length;
};
