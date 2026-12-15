// How check:public reads bytes as text: every way a reader might decode them, split at every line
// ending a reader might take. Plain Node, so CI's text job runs it with no install.
// - A byte order mark says UTF-32 or UTF-16 (either byte order); UTF-8's is dropped. Bytes with a
//   NUL and no mark are also read as UTF-16 both ways and with the NULs taken out.
// - Bytes that are not UTF-8 are read twice: as UTF-8 as far as it goes (a bad byte becomes U+FFFD,
//   the rest still reads), and as latin1, which reads any bytes. A file with a BOM is read as latin1
//   too, so a binary file that happens to start like one hides no ASCII.
// - Lines end at CRLF, CR, LF, NUL, U+2028 and U+2029, so a file whose lines end in CR alone is
//   not one long line that a single allow marker covers.
import { isUtf8 } from "node:buffer";

/** Every line ending a reader may take. */
export const LINE_BREAK = /\r\n|[\n\r\0\u2028\u2029]/u;

const LFS_POINTER = "version https://git-lfs.github.com/spec/v1\n";

/** Whether `bytes` are a Git LFS pointer, whose real content lives elsewhere. */
export const isLfsPointer = (bytes: Uint8Array): boolean =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    .subarray(0, LFS_POINTER.length)
    .toString("latin1") === LFS_POINTER;

const utf32 = (bytes: Buffer, bigEndian: boolean): string => {
  const points: string[] = [];
  for (let at = 4; at + 4 <= bytes.length; at += 4) {
    const point = bigEndian ? bytes.readUInt32BE(at) : bytes.readUInt32LE(at);
    points.push(point <= 0x10_ff_ff ? String.fromCodePoint(point) : "\uFFFD");
  }
  return points.join("");
};

/** `bytes` from `start` (past a byte order mark, when there is one) as UTF-16. */
const utf16 = (bytes: Buffer, bigEndian: boolean, start = 2): string => {
  // An odd last byte is no character.
  const body = Buffer.from(
    bytes.subarray(start, bytes.length - ((bytes.length - start) % 2))
  );
  return (bigEndian ? body.swap16() : body).toString("utf16le");
};

const starts = (bytes: Buffer, ...prefix: number[]) =>
  prefix.every((byte, index) => bytes[index] === byte);

/** The decodings of `bytes` a reader might see, most likely first. */
const decodings = (bytes: Buffer): string[] => {
  if (starts(bytes, 0xff, 0xfe, 0, 0)) {
    return [utf32(bytes, false), bytes.toString("latin1")];
  }
  if (starts(bytes, 0, 0, 0xfe, 0xff)) {
    return [utf32(bytes, true), bytes.toString("latin1")];
  }
  if (starts(bytes, 0xff, 0xfe)) {
    return [utf16(bytes, false), bytes.toString("latin1")];
  }
  if (starts(bytes, 0xfe, 0xff)) {
    return [utf16(bytes, true), bytes.toString("latin1")];
  }
  // TextDecoder drops a UTF-8 BOM and reads a bad byte as U+FFFD.
  const text = new TextDecoder("utf-8").decode(bytes);
  const read = isUtf8(bytes) ? [text] : [text, bytes.toString("latin1")];
  // UTF-16 or UTF-32 with no byte order mark: ASCII in UTF-16LE is valid UTF-8 with a NUL after
  // every character, which a NUL line break cuts into one-character lines. Read it as UTF-16 both
  // ways, and with its NULs taken out.
  return bytes.includes(0)
    ? [
        ...read,
        utf16(bytes, false, 0),
        utf16(bytes, true, 0),
        new TextDecoder("utf-8").decode(bytes.filter((byte) => byte !== 0)),
      ]
    : read;
};

/** Each decoding of `bytes`, as lines. */
export const readings = (bytes: Uint8Array): string[][] =>
  decodings(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)).map(
    (text) => text.split(LINE_BREAK)
  );
