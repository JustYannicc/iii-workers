// What a picture's bytes say without decoding it: its sides, and whether a JPEG holds anything
// beside what draws it. A file of a few kilobytes can unpack to gigabytes, so the sides are read
// from the head before anything decodes it.

export interface Sides {
  readonly height: number;
  readonly width: number;
}

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

/** A JPEG's markers of a frame: 0xC0 to 0xCF without the tables and the reserved one among them. */
const isFrame = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

/**
 * A marker that has no length after it, or that starts the picture's data: before the frame, none
 * belongs there, and going on past one could read other sides than a decoder does.
 */
const endsHead = (marker: number) =>
  marker <= 0x01 || (marker >= 0xd0 && marker <= 0xda);

const jpegSides = (bytes: Buffer): Sides | undefined => {
  let at = 2;
  while (at + 9 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes.readUInt8(at + 1);
    if (isFrame(marker)) {
      return {
        height: bytes.readUInt16BE(at + 5),
        width: bytes.readUInt16BE(at + 7),
      };
    }
    if (endsHead(marker)) {
      return undefined;
    }
    // 0xFF before a marker only fills; any other marker has its length after it.
    at += marker === 0xff ? 1 : 2 + bytes.readUInt16BE(at + 2);
  }
  return undefined;
};

const webpSides = (bytes: Buffer): Sides | undefined => {
  switch (bytes.toString("latin1", 12, 16)) {
    case "VP8X": {
      return {
        height: 1 + bytes.readUIntLE(27, 3),
        width: 1 + bytes.readUIntLE(24, 3),
      };
    }
    case "VP8L": {
      const packed = bytes.readUInt32LE(21);
      return {
        height: 1 + (Math.floor(packed / 2 ** 14) % 2 ** 14),
        width: 1 + (packed % 2 ** 14),
      };
    }
    case "VP8 ": {
      return {
        height: bytes.readUInt16LE(28) % 2 ** 14,
        width: bytes.readUInt16LE(26) % 2 ** 14,
      };
    }
    default: {
      return undefined;
    }
  }
};

/** The sides of a JPEG, PNG or WebP as its head has them; undefined for anything else. */
export const sidesOf = (bytes: Buffer): Sides | undefined => {
  if (bytes.length < 32) {
    return undefined;
  }
  if (bytes.readUInt16BE(0) === 0xff_d8) {
    return jpegSides(bytes);
  }
  if (bytes.subarray(0, PNG.length).equals(PNG)) {
    return { height: bytes.readUInt32BE(20), width: bytes.readUInt32BE(16) };
  }
  return bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP"
    ? webpSides(bytes)
    : undefined;
};

/** Where the scan that starts at `from` ends: 0xFF stands in it only before 0 or a restart marker. */
const scanEnd = (bytes: Buffer, from: number): number => {
  let at = bytes.indexOf(0xff, from);
  while (at !== -1 && at + 1 < bytes.length) {
    const next = bytes.readUInt8(at + 1);
    if (next !== 0 && (next < 0xd0 || next > 0xd7)) {
      return at;
    }
    at = bytes.indexOf(0xff, at + 2);
  }
  return bytes.length;
};

/** The parts of a JPEG that draw it, beside its frame and scans: tables, and JFIF without a thumbnail. */
const draws = (marker: number, segment: Buffer): boolean =>
  [0xc4, 0xdb, 0xdd].includes(marker) ||
  (marker === 0xe0 &&
    segment.length === 14 &&
    segment.toString("latin1", 0, 5) === "JFIF\0");

/**
 * The sides of a JPEG that holds only what draws it, undefined for any other bytes. It goes by what
 * may be in one, so EXIF with the place a photo was taken, XMP, a comment, a second picture, bytes
 * after the end and whatever else a file can carry are all out.
 */
export const plainJpegSides = (bytes: Buffer): Sides | undefined => {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xff_d8) {
    return undefined;
  }
  let at = 2;
  let sides: Sides | undefined;
  let scanned = false;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes.readUInt8(at + 1);
    const end = at + 2 + bytes.readUInt16BE(at + 2);
    const segment = bytes.subarray(at + 4, end);
    if (end < at + 4 || end > bytes.length) {
      return undefined;
    }
    if (marker >= 0xc0 && marker <= 0xc2 && sides === undefined) {
      if (segment.length < 6) {
        return undefined;
      }
      sides = {
        height: segment.readUInt16BE(1),
        width: segment.readUInt16BE(3),
      };
      at = end;
    } else if (marker === 0xda && sides !== undefined) {
      scanned = true;
      at = scanEnd(bytes, end);
    } else if (draws(marker, segment)) {
      at = end;
    } else {
      return undefined;
    }
  }
  return scanned &&
    at + 2 === bytes.length &&
    bytes.readUInt16BE(at) === 0xff_d9
    ? sides
    : undefined;
};
