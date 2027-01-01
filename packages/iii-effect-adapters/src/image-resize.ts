// iii's `image-resize` worker, which decodes a JPEG, PNG or WebP and writes it anew, smaller: bytes
// in, bytes out, over two iii streams. It applies the EXIF orientation and drops all other metadata
// (https://github.com/iii-hq/workers/tree/main/image-resize).
import { Effect, Schema } from "effect";
import type { Duration } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { InputStream, OutputStream } from "iii-sdk";

import { IIIOutputStream, IIIStream } from "./stream.ts";

const Side = Schema.Int.check(Schema.isGreaterThan(0));

/** `image_resize::resize`, as far as a JPEG that fits a box needs it. */
export const resizeImage = defineFunction({
  description: "Writes an image anew as a JPEG that fits a box.",
  id: "image_resize::resize",
  input: Schema.Struct({
    input_channel: IIIStream,
    output_channel: IIIOutputStream,
    metadata: Schema.Struct({
      max_bytes: Side,
      output_format: Schema.Literal("jpeg"),
      strategy: Schema.Literal("scale-to-fit"),
      target_height: Side,
      target_width: Side,
    }),
  }),
  output: Schema.Struct({
    format: Schema.Literal("jpeg"),
    height: Side,
    width: Side,
  }),
});

/**
 * `image` as a JPEG no larger than `side` pixels either way and `maxBytes` bytes, with the sides
 * the worker says it has. `bytes` is undefined when more came than was asked for. Fails with
 * `CallFailed`; its code is the worker's or the engine's.
 */
export const asSmallJpeg = Effect.fnUntraced(function* asSmallJpeg(
  image: Uint8Array,
  box: {
    readonly maxBytes: number;
    readonly side: number;
    readonly timeout: Duration.Input;
  }
) {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const sink = new WritableStream<Uint8Array>({
    write(chunk, controller) {
      length += chunk.length;
      if (length > box.maxBytes) {
        controller.error(new Error("more bytes than asked for"));
        return;
      }
      chunks.push(chunk);
    },
  });
  const { height, width } = yield* call(
    resizeImage,
    {
      input_channel: InputStream.from(Buffer.from(image)),
      output_channel: OutputStream.to(sink),
      metadata: {
        max_bytes: box.maxBytes,
        output_format: "jpeg",
        strategy: "scale-to-fit",
        target_height: box.side,
        target_width: box.side,
      },
    },
    { timeout: box.timeout }
  );
  return {
    bytes: length > box.maxBytes ? undefined : Buffer.concat(chunks),
    height,
    width,
  };
});
