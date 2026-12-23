// Only a bounded PNG from image-resize may leave this module for the store.
import { Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { call, defineFunction, EvlogLogger } from "iii-effect";
import { IIIStream } from "iii-effect-adapters/stream";
import { InputStream, OutputStream } from "iii-sdk";

import { bitmapPng } from "./site-icon-bitmap.ts";

const SIDE = 64;
const MAX_BYTES = 32 * 1024;
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const END = Buffer.from("0000000049454e44ae426082", "hex");

const png = (bytes: Buffer) =>
  bytes.length >= 57 &&
  bytes.subarray(0, PNG.length).equals(PNG) &&
  bytes.subarray(-END.length).equals(END);

const embedded = (bytes: Buffer) => {
  if (bytes.length < 6 || bytes.readUInt32LE() !== 0x00_01_00_00) {
    return null;
  }
  const count = bytes.readUInt16LE(4);
  const start = 6 + count * 16;
  if (start > bytes.length) {
    return null;
  }
  let largest: Buffer | null = null;
  for (let at = 6; at < start; at += 16) {
    const size = bytes.readUInt32LE(at + 8);
    const offset = bytes.readUInt32LE(at + 12);
    if (offset >= start && offset + size <= bytes.length) {
      const image = bytes.subarray(offset, offset + size);
      if (png(image)) {
        return image;
      }
      if (image.length > (largest?.length ?? 0)) {
        largest = image;
      }
    }
  }
  // Most favicons hold only bitmaps, which image-resize does not read.
  return largest && bitmapPng(largest);
};

/** Check signatures and framing here. The decoder must still accept the image. */
export const raster = (bytes: Buffer, icoOnly = false) => {
  if (icoOnly) {
    return embedded(bytes);
  }
  if (png(bytes)) {
    return bytes;
  }
  if (
    bytes.length >= 20 &&
    bytes.readUIntBE(0, 3) === 0xff_d8_ff &&
    bytes.readUInt16BE(bytes.length - 2) === 0xff_d9
  ) {
    return bytes;
  }
  if (
    bytes.length >= 20 &&
    bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.readUInt32LE(4) + 8 === bytes.length &&
    bytes.toString("latin1", 8, 15) === "WEBPVP8" &&
    [32, 76, 88].includes(bytes[15] ?? 0)
  ) {
    return bytes;
  }
  return embedded(bytes);
};

const Output = Schema.declare(
  (value: unknown): value is OutputStream => value instanceof OutputStream,
  { identifier: "IconOutput", toCodecJson: constUndefined }
);

export const resizeIcon = defineFunction({
  description: "Re-encodes an image as a small PNG over iii streams.",
  id: "image_resize::resize",
  input: Schema.Struct({
    input_channel: IIIStream,
    output_channel: Output,
    metadata: Schema.Struct({
      max_bytes: Schema.Int,
      output_format: Schema.Literal("png"),
      strategy: Schema.Literal("scale-to-fit"),
      target_height: Schema.Int,
      target_width: Schema.Int,
    }),
  }),
  output: Schema.Struct({
    format: Schema.Literal("png"),
    height: Schema.Int,
    width: Schema.Int,
  }),
});

export const thumbnail = Effect.fnUntraced(function* thumbnail(image: Buffer) {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const sink = new WritableStream<Uint8Array>({
    write(chunk, controller) {
      length += chunk.length;
      if (length > MAX_BYTES) {
        controller.error(new Error("Site icon too large"));
        return;
      }
      chunks.push(chunk);
    },
  });
  const log = yield* EvlogLogger;
  log.set({ site_icon: { input_bytes: image.length } });
  const result = yield* call(
    resizeIcon,
    {
      input_channel: InputStream.from(image),
      output_channel: OutputStream.to(sink),
      metadata: {
        max_bytes: MAX_BYTES,
        output_format: "png",
        strategy: "scale-to-fit",
        target_height: SIDE,
        target_width: SIDE,
      },
    },
    { timeout: "30 seconds" }
  );
  const bytes = Buffer.concat(chunks);
  if (
    png(bytes) &&
    length <= MAX_BYTES &&
    result.width > 0 &&
    result.width <= SIDE &&
    result.height > 0 &&
    result.height <= SIDE &&
    bytes.readUInt32BE(16) === result.width &&
    bytes.readUInt32BE(20) === result.height
  ) {
    log.set({
      site_icon: {
        png_bytes: length,
        width: result.width,
        height: result.height,
      },
    });
    return bytes.toString("base64");
  }
  return null;
});
