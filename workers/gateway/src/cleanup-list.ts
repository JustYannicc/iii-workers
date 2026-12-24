// The door's own model in the proxy's OpenAI-format `GET /v1/models`, for the apps that only offer
// what a server lists. The row is written into the proxy's own text, so every other byte stays.
import { isUtf8 } from "node:buffer";
import { gunzipSync, zstdDecompressSync } from "node:zlib";

import { Option, Schema } from "effect";

import { CLEANUP_MODEL } from "./cleanup-peek.ts";
import { rowEnds } from "./list-rows.ts";

const ROW = JSON.stringify({
  id: CLEANUP_MODEL,
  object: "model",
  created: 0,
  owned_by: "iii",
});

const decodeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Array(Schema.Struct({ id: Schema.String })),
      object: Schema.Literal("list"),
    })
  )
);

/** The encodings the proxy compresses a list with, for a caller that accepts them. */
const decoders = new Map([
  [
    "gzip",
    (body: Buffer, most: number) => gunzipSync(body, { maxOutputLength: most }),
  ],
  [
    "zstd",
    (body: Buffer, most: number) =>
      zstdDecompressSync(body, { maxOutputLength: most }),
  ],
]);
export const isListEncoding = (encoding: string) =>
  encoding === "" || encoding === "identity" || decoders.has(encoding);

/**
 * The list in `body` as plain JSON with the door's model last; undefined when it cannot be read, is
 * empty, unpacks to more than `most` bytes or has the name already.
 */
export const withCleanupModel = (
  body: Buffer,
  encoding: string,
  most: number
) => {
  const text = Option.getOrUndefined(
    Option.liftThrowable(() => {
      const plain = decoders.get(encoding)?.(body, most) ?? body;
      return isUtf8(plain) ? plain.toString("utf-8") : undefined;
    })()
  );
  const list = Option.getOrUndefined(decodeList(text));
  if (text === undefined || list === undefined) {
    return;
  }
  const ends = rowEnds(text);
  const end = ends.at(-1);
  if (
    end === undefined ||
    ends.length !== list.data.length ||
    list.data.some(({ id }) => id === CLEANUP_MODEL)
  ) {
    return;
  }
  return Buffer.from(`${text.slice(0, end + 1)},${ROW}${text.slice(end + 1)}`);
};
