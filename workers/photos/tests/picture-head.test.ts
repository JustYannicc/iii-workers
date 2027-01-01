// What a picture's bytes say before anything decodes them, over made-up files.
import assert from "node:assert/strict";

import { test } from "vitest";

import { plainJpegSides, sidesOf } from "../src/picture-head.ts";
import { jpegWith, part } from "./made-files.ts";

const SIDES = { height: 768, width: 1024 };

/** The sides read from a WebP of one kind, with what `write` puts into its head. */
const webp = (kind: string, write: (file: Buffer) => void) => {
  const file = Buffer.alloc(40);
  file.write("RIFF", 0, "latin1");
  file.write(`WEBP${kind}`, 8, "latin1");
  write(file);
  return sidesOf(file);
};

test("the sides are read from the head of a JPEG, a PNG and each kind of WebP", () => {
  assert.deepEqual(sidesOf(jpegWith({})), SIDES);
  // EXIF and bytes that only fill stand before the frame in a phone's file.
  const more = Buffer.concat([part(0xe1, "Exif\0\0made up"), Buffer.of(0xff)]);
  assert.deepEqual(sidesOf(jpegWith({ more })), SIDES);

  const png = Buffer.alloc(40);
  png.write("89504e470d0a1a0a0000000d49484452", "hex");
  png.writeUInt32BE(1024, 16);
  png.writeUInt32BE(768, 20);
  assert.deepEqual(sidesOf(png), SIDES);

  assert.deepEqual(
    webp("VP8X", (file) => {
      file.writeUIntLE(1023, 24, 3);
      file.writeUIntLE(767, 27, 3);
    }),
    SIDES
  );
  assert.deepEqual(
    webp("VP8L", (file) => {
      file.writeUInt32LE(1023 + 767 * 2 ** 14, 21);
    }),
    SIDES
  );
  assert.deepEqual(
    webp("VP8 ", (file) => {
      file.writeUInt16LE(1024, 26);
      file.writeUInt16LE(768, 28);
    }),
    SIDES
  );
});

test("a file that is no such picture has no sides, whatever it is called", () => {
  for (const file of [
    Buffer.alloc(0),
    Buffer.from("IMG_1.jpg is only some text, and long enough to look into"),
    Buffer.concat([Buffer.of(0xff, 0xd8), Buffer.alloc(40)]),
    Buffer.concat([Buffer.of(0xff, 0xd8), Buffer.alloc(40, 0xff)]),
    Buffer.from(`\0\0\0\u0018ftypheic${"\0".repeat(40)}`, "latin1"),
  ]) {
    assert.equal(sidesOf(file), undefined);
  }
});

// Prevents: other sides read here than by the decoder after it.
test("a JPEG with a marker before its frame that has no length, or a scan, has no sides", () => {
  for (const marker of [0x00, 0x01, 0xd0, 0xd7, 0xd8, 0xd9, 0xda]) {
    const more = Buffer.of(0xff, marker, 0, 4, 0, 0);
    assert.equal(sidesOf(jpegWith({ more })), undefined, marker.toString(16));
  }
});

test("a JPEG of nothing but what draws it is plain, a progressive one too", () => {
  assert.deepEqual(plainJpegSides(jpegWith({})), SIDES);
  const scans = Buffer.concat([
    Buffer.of(5, 5),
    part(0xc4, Buffer.alloc(20)),
    part(0xda, Buffer.of(1, 1, 0, 1, 5, 0)),
    Buffer.of(6, 6),
  ]);
  assert.deepEqual(plainJpegSides(jpegWith({ scan: scans })), SIDES);
});

// Prevents: the place a photo was taken leaving inside the picture.
test("a JPEG that carries anything more is not plain", () => {
  const plain = jpegWith({});
  const files = {
    "EXIF, with the place": jpegWith({ more: part(0xe1, "Exif\0\0made up") }),
    XMP: jpegWith({ more: part(0xe1, "http://ns.adobe.com/xap/1.0/\0<x/>") }),
    "IPTC, with a caption": jpegWith({
      more: part(0xed, "Photoshop 3.0\0made up"),
    }),
    "a colour profile": jpegWith({ more: part(0xe2, "ICC_PROFILE\0made up") }),
    "a comment": jpegWith({ more: part(0xfe, "made up") }),
    "a comment after the scan": jpegWith({
      scan: Buffer.concat([Buffer.of(7), part(0xfe, "made up")]),
    }),
    "a thumbnail": jpegWith({
      more: part(0xe0, "JFIF\0\u0001\u0002\0\0\u0001\0\u0001\u0001\u0001abc"),
    }),
    "another frame": jpegWith({ more: part(0xc0, Buffer.alloc(9, 1)) }),
    "bytes after the end": Buffer.concat([plain, Buffer.from("more")]),
    "a second picture": Buffer.concat([plain, plain]),
    "no end": plain.subarray(0, -2),
    "a length past the end": jpegWith({
      more: Buffer.of(0xff, 0xdb, 0xff, 0xff),
    }),
    "a length of nothing": jpegWith({ more: Buffer.of(0xff, 0xdb, 0, 0) }),
    "no frame": Buffer.of(0xff, 0xd8, 0xff, 0xd9),
    nothing: Buffer.alloc(0),
  };
  for (const [what, file] of Object.entries(files)) {
    assert.equal(plainJpegSides(file), undefined, what);
  }
});
