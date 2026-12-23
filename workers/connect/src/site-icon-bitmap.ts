// A favicon's bitmap as a PNG. An .ico holds each picture as a PNG or as a Windows bitmap without
// its file header: a 40-byte header, a palette for 8 bits or fewer, rows from the bottom up padded
// to 4 bytes, then a mask of one bit per pixel. image-resize decodes the PNG again, so nothing here
// has to be trusted beyond its lengths.
import { crc32, deflateSync } from "node:zlib";

const HEADER = 40;
/** An .ico's picture is at most this wide and high. */
const MAX_SIDE = 256;
const SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
};

/** A PNG of rows of RGBA pixels, each row after its filter byte. */
const pngOf = (width: number, height: number, rows: Buffer) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // 8 bits per channel, RGBA.
  header.writeUInt8(8, 8);
  header.writeUInt8(6, 9);
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

/** Bytes a row takes at `bits` per pixel, padded to 4. */
const strideOf = (width: number, bits: number) =>
  Math.ceil((width * bits) / 32) * 4;

/** The palette's place or the sample itself: `bits` bits of the row, the first pixel highest. */
const sampleAt = (bytes: Buffer, row: number, x: number, bits: number) => {
  const at = x * bits;
  const byte = bytes.readUInt8(row + Math.floor(at / 8));
  return Math.floor(byte / 2 ** (8 - bits - (at % 8))) % 2 ** bits;
};

const fits = (side: number) =>
  Number.isInteger(side) && side > 0 && side <= MAX_SIDE;

/** What the header says, when it is an uncompressed bitmap whose every part is there. */
const layoutOf = (bytes: Buffer) => {
  if (bytes.length < HEADER || bytes.readUInt32LE(0) !== HEADER) {
    return;
  }
  const width = bytes.readInt32LE(4);
  // Twice the picture's height: its rows, then the mask's.
  const height = bytes.readInt32LE(8) / 2;
  const bits = bytes.readUInt16LE(14);
  if (
    !fits(width) ||
    !fits(height) ||
    ![1, 4, 8, 24, 32].includes(bits) ||
    bytes.readUInt32LE(16) !== 0
  ) {
    return;
  }
  const used = bytes.readUInt32LE(32);
  const colours = bits > 8 ? 0 : used || 2 ** bits;
  const pixels = HEADER + colours * 4;
  const mask = pixels + strideOf(width, bits) * height;
  const end = mask + strideOf(width, 1) * height;
  // A 32-bit picture has its own transparency, and some leave the mask out.
  if (colours > 256 || bytes.length < (bits === 32 ? mask : end)) {
    return;
  }
  return {
    bits,
    colours,
    height,
    mask,
    masked: bytes.length >= end,
    pixels,
    width,
  };
};

/** The bitmap as a PNG, or null for one this does not read. */
export const bitmapPng = (bytes: Buffer): Buffer | null => {
  const layout = layoutOf(bytes);
  if (layout === undefined) {
    return null;
  }
  const { bits, colours, height, mask, masked, pixels, width } = layout;
  const rows = Buffer.alloc((width * 4 + 1) * height);
  let opaque = false;
  for (let y = 0; y < height; y += 1) {
    const fromBottom = height - 1 - y;
    const row = pixels + strideOf(width, bits) * fromBottom;
    const maskRow = mask + strideOf(width, 1) * fromBottom;
    for (let x = 0; x < width; x += 1) {
      const place = bits > 8 ? 0 : sampleAt(bytes, row, x, bits);
      if (bits <= 8 && place >= colours) {
        return null;
      }
      const from = bits > 8 ? row + (x * bits) / 8 : HEADER + place * 4;
      const to = y * (width * 4 + 1) + 1 + x * 4;
      rows[to] = bytes.readUInt8(from + 2);
      rows[to + 1] = bytes.readUInt8(from + 1);
      rows[to + 2] = bytes.readUInt8(from);
      const hidden = masked && sampleAt(bytes, maskRow, x, 1) === 1;
      const alpha = bits === 32 ? bytes.readUInt8(from + 3) : 255;
      rows[to + 3] = bits !== 32 && hidden ? 0 : alpha;
      opaque ||= rows[to + 3] !== 0;
    }
  }
  // Nothing to see: an old 32-bit picture that left its transparency empty, or an empty one.
  return opaque ? pngOf(width, height, rows) : null;
};
