// The one place that decides what leaves as a picture a model sees. A library hands over a photo's
// bytes as it has them and gets back what photos::view answers:
//
//   import { shown } from "photos/picture";
//
// The picture is always written anew, also a small one, so the place, the time and the camera in a
// photo's file never come along. Nothing is stored: the bytes live as long as the call.
import { Effect } from "effect";
import { asSmallJpeg } from "iii-effect-adapters/image-resize";
import type { CallFailed } from "iii-effect/contract";

import { plainJpegSides, sidesOf } from "./picture-head.ts";
import {
  LibraryRefused,
  LibraryUnavailable,
  PICTURE_BYTES,
  PICTURE_SIDE,
} from "./shapes.ts";
import type { Shown } from "./shapes.ts";

// What is decoded at most: more than a phone's largest file, and as many pixels as image-resize
// takes.
const MOST_BYTES = 32 * 1024 * 1024;
const MOST_PIXELS = 50_000_000;

const refused = (reason: string) => new LibraryRefused({ reason });

// The engine's codes for a call image-resize never finished, so another try can help. Any other
// code is its own word on these bytes.
const PASSING = new Set([
  "TIMEOUT",
  "caller_unanswered",
  "function_not_found",
  "interrupted",
  "invocation_stopped",
  "rules_unavailable",
]);

const failedAs = ({ code }: CallFailed) =>
  PASSING.has(code)
    ? new LibraryUnavailable({
        reason: `iii's image-resize worker, which makes the picture small, did not answer (${code})`,
      })
    : refused(`iii's image-resize worker could not read the photo (${code})`);

/** Whether these bytes are a picture photos::view may answer: one plain JPEG within its limits. */
export const isShowable = (bytes: Buffer): boolean => {
  const sides = plainJpegSides(bytes);
  return (
    sides !== undefined &&
    bytes.length <= PICTURE_BYTES &&
    Math.min(sides.height, sides.width) > 0 &&
    Math.max(sides.height, sides.width) <= PICTURE_SIDE
  );
};

/**
 * The answer that holds these bytes and nothing else. Only ever made from bytes that were looked at:
 * base64 text can carry words beside them, which decoding skips.
 */
export const answerOf = (bytes: Buffer): typeof Shown.Type => ({
  content: [
    { data: bytes.toString("base64"), mime: "image/jpeg", type: "image" },
  ],
});

/** A photo's bytes as the one small picture photos::view answers. */
export const shown = Effect.fnUntraced(function* shown(photo: Uint8Array) {
  const bytes = Buffer.from(photo.buffer, photo.byteOffset, photo.byteLength);
  if (bytes.length > MOST_BYTES) {
    return yield* refused("the photo's file is too large to be shown");
  }
  const sides = sidesOf(bytes);
  if (sides === undefined) {
    return yield* refused(
      "only a JPEG, PNG or WebP can be shown, and this file is none"
    );
  }
  if (sides.height * sides.width > MOST_PIXELS) {
    return yield* refused("the photo has too many pixels to be shown");
  }
  const small = yield* asSmallJpeg(bytes, {
    maxBytes: PICTURE_BYTES,
    side: PICTURE_SIDE,
    timeout: "10 seconds",
  }).pipe(Effect.mapError(failedAs));
  if (small.bytes === undefined || !isShowable(small.bytes)) {
    return yield* refused(
      "iii's image-resize worker answered something else than one small, plain JPEG"
    );
  }
  return answerOf(small.bytes);
});
