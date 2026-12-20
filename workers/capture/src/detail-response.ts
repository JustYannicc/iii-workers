import type { ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";

import { Effect } from "effect";

import { CaptureError } from "./contracts.ts";
import type { Detail } from "./contracts.ts";

// Escape bounded pieces of a single value. JSON escapes an unmatched surrogate at a
// boundary, so the parser still reconstructs the original pair.
const escaped = function* escaped(value: string) {
  const size = 32 * 1024;
  for (let i = 0; i < value.length; i += size) {
    yield JSON.stringify(value.slice(i, i + size)).slice(1, -1);
  }
};

const encode = function* encode({ text, transcript, ...metadata }: Detail) {
  yield JSON.stringify(metadata).slice(0, -1);
  yield ',"text":"';
  yield* escaped(text);
  if (transcript !== undefined) {
    yield '","transcript":"';
    yield* escaped(transcript);
  }
  yield '"}';
};

export const sendDetail = (res: ServerResponse, item: Detail) =>
  Effect.tryPromise({
    try: async (signal) => {
      res.writeHead(200, {
        "cache-control": "no-store",
        "content-type": "application/json",
        "x-content-type-options": "nosniff",
      });
      await pipeline(encode(item), res, { signal });
    },
    catch: () => new CaptureError({ reason: "unavailable" }),
  });
