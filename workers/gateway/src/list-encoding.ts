// The encodings the proxy compresses a model list with, for a caller that accepts them.
import { isUtf8 } from "node:buffer";
import {
  gunzipSync,
  gzipSync,
  zstdCompressSync,
  zstdDecompressSync,
} from "node:zlib";

import { Option } from "effect";

const encodings = new Map([
  [
    "gzip",
    {
      pack: (body: Buffer) => gzipSync(body),
      unpack: (body: Buffer, most: number) =>
        gunzipSync(body, { maxOutputLength: most }),
    },
  ],
  [
    "zstd",
    {
      pack: (body: Buffer) => zstdCompressSync(body),
      unpack: (body: Buffer, most: number) =>
        zstdDecompressSync(body, { maxOutputLength: most }),
    },
  ],
]);

export const isListEncoding = (encoding: string) =>
  encoding === "" || encoding === "identity" || encodings.has(encoding);

/** The text of a list; undefined when it cannot be unpacked, is over `most` bytes or is no UTF-8. */
export const unpackList = (body: Buffer, encoding: string, most: number) =>
  Option.getOrUndefined(
    Option.liftThrowable(() => {
      const plain = encodings.get(encoding)?.unpack(body, most) ?? body;
      return isUtf8(plain) ? plain.toString("utf-8") : undefined;
    })()
  );

export const packList = (text: string, encoding: string) => {
  const body = Buffer.from(text);
  return encodings.get(encoding)?.pack(body) ?? body;
};
