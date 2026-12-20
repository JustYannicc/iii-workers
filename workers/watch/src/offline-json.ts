import { readSync, writeSync } from "node:fs";

import { Option, Schema } from "effect";

const limit = 2 * 1024 * 1024;

// JSON.parse keeps only the last occurrence of a key. Require a round trip
// so duplicates and rounded numeric literals cannot silently change evidence.
// The comparison ignores layout. Decoded strings retain their whitespace.
const compact = (text: string) => text.replaceAll(/[ \t\r\n]/gu, "");

export const decodeInput = <T>(schema: Schema.ConstraintDecoder<T>) => {
  const decode = Schema.decodeUnknownOption(schema, {
    onExcessProperty: "error",
  });
  return (bytes: Uint8Array) => {
    if (bytes.length > limit) {
      return Option.none<T>();
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    return compact(JSON.stringify(value)) === compact(text)
      ? decode(value)
      : Option.none<T>();
  };
};

export const readInput = () => {
  const bytes = Buffer.alloc(limit + 1);
  let size = 0;
  while (size < bytes.length) {
    const count = readSync(0, bytes, size, bytes.length - size, null);
    if (count === 0) {
      break;
    }
    size += count;
  }
  return bytes.subarray(0, size);
};

// A stream can emit an error after main returns. Finish the short write
// here so a closed pipe cannot print a stack trace with local paths.
export const write = (fd: 1 | 2, line: string, code: 0 | 1 | 2) => {
  try {
    return writeSync(fd, line) === Buffer.byteLength(line) ? code : 2;
  } catch {
    return 2;
  }
};
