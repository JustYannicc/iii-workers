import type { Transform } from "node:stream";
import {
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createZstdDecompress,
} from "node:zlib";

import { usageReader } from "./usage.ts";

/**
 * A decompressor for the copy the usage reader gets, by Content-Encoding: undefined for plain
 * bytes, null for an encoding it cannot read (then no usage is read; the relay is unaffected).
 */
const decompressorFor = (
  encoding: string | string[] | undefined
): Transform | null | undefined => {
  const name = (Array.isArray(encoding) ? encoding.join(",") : (encoding ?? ""))
    .trim()
    .toLowerCase();
  switch (name) {
    case "":
    case "identity": {
      return undefined;
    }
    case "gzip":
    case "x-gzip": {
      return createGunzip();
    }
    case "deflate": {
      return createInflate();
    }
    case "br": {
      return createBrotliDecompress();
    }
    case "zstd": {
      return createZstdDecompress();
    }
    default: {
      return null;
    }
  }
};

// Only the copy is decompressed. A decoder failure cannot change the answer
// sent to the client. On cancellation, drain any bytes already handed to it.
export const answerCopy = (
  encoding: string | string[] | undefined,
  streamed: boolean,
  options: { messages: boolean; countDeltas: boolean }
) => {
  const decompress = decompressorFor(encoding);
  const reader = usageReader(streamed, options);
  let broken = false;
  decompress?.on("data", (chunk: Buffer) => {
    reader.feed(chunk);
  });
  decompress?.on("error", () => {
    broken = true;
  });
  return {
    reader,
    feed: (chunk: Buffer) => {
      if (decompress === undefined) {
        reader.feed(chunk);
      } else if (decompress !== null && !broken) {
        decompress.write(chunk);
      }
    },
    drain(record: () => void) {
      if (!decompress || decompress.destroyed) {
        record();
        return;
      }
      decompress.once("close", record);
      decompress.end();
    },
  };
};
