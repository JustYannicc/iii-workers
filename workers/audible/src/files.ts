// Copies live in iii's storage worker under the account and marketplace they were made for:
// `<prefix><account>/<marketplace>/<asin>/book.m4b` (or `.mp3` for a title Audible serves without
// DRM), `cover.jpg`, and `copy.json`, which describes the copy and is written last, so a copy is in
// storage exactly when its `copy.json` is. A book one account owns in one marketplace is never
// served from another's copy. Copies made before the account and marketplace were in the key, at
// `<prefix><asin>/`, are not read: nothing says whose they were, so the book is copied again under
// its own key, and the old files stay where they are for whoever still points at them. Files go up
// with a signed PUT that streams from this host's disk; only the signed address crosses the engine.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import { Copy } from "./contracts.ts";
import type { Marketplace } from "./service.ts";

export const presignUrl = defineFunction({
  description: "A signed address for one object (iii's storage worker).",
  id: "storage::presignUrl",
  input: Schema.Struct({
    bucket: Schema.String,
    content_type: Schema.optionalKey(Schema.String),
    expires_in_seconds: Schema.Int,
    key: Schema.String,
    method: Schema.Literals(["GET", "PUT"]),
  }),
  output: Schema.Struct({ expires_at: Schema.String, url: Schema.String }),
});

export const putObject = defineFunction({
  description: "Write a small object (iii's storage worker).",
  id: "storage::putObject",
  input: Schema.Struct({
    body: Schema.String,
    bucket: Schema.String,
    content_type: Schema.String,
    key: Schema.String,
  }),
  output: Schema.Struct({ etag: Schema.optionalKey(Schema.String) }),
});

export const getObject = defineFunction({
  description: "Read a small object (iii's storage worker).",
  id: "storage::getObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({ body: Schema.String }),
});

export const headObject = defineFunction({
  description: "An object's size and type (iii's storage worker).",
  id: "storage::headObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({ content_type: Schema.String, size: Schema.Int }),
});

export class StorageTroubleError extends Error {
  override readonly name = "StorageTroubleError";
}

/**
 * Whose copy of which book: the account by its name in connect (a slug, never the default left
 * unnamed), the marketplace it is owned in, and the ASIN.
 */
export interface Place {
  readonly account: string;
  readonly marketplace: Marketplace;
  readonly asin: string;
}

/** The folder of one place's copy, under the prefix. */
export const folderOf = ({ account, asin, marketplace }: Place) =>
  `${account}/${marketplace}/${asin}/`;

export const keysOf = (prefix: string, place: Place) => {
  const folder = `${prefix}${folderOf(place)}`;
  return {
    cover: `${folder}cover.jpg`,
    meta: `${folder}copy.json`,
    mp3: `${folder}book.mp3`,
    m4b: `${folder}book.m4b`,
  };
};

const CopyJson = Schema.fromJsonString(Copy);

/** The copy storage holds of a book, if it holds one. */
export const storedCopy = (bucket: string, prefix: string, place: Place) =>
  call(getObject, { bucket, key: keysOf(prefix, place).meta }).pipe(
    Effect.flatMap(({ body }) =>
      Schema.decodeUnknownEffect(CopyJson)(
        Buffer.from(body, "base64").toString("utf-8")
      )
    ),
    // A description whose audio was deleted since (a feed taking a book out with its files) is
    // no copy: it is made again.
    Effect.tap((copy) =>
      call(headObject, { bucket: copy.file.bucket, key: copy.file.key })
    ),
    Effect.option
  );

/** Write a copy's description: the copy exists from here on. */
export const recordCopy = (
  bucket: string,
  prefix: string,
  place: Place,
  copy: Copy
) =>
  call(putObject, {
    body: Buffer.from(Schema.encodeSync(CopyJson)(copy)).toString("base64"),
    bucket,
    content_type: "application/json",
    key: keysOf(prefix, place).meta,
  });

/** Stream a file of this host into storage. */
export const upload = (
  bucket: string,
  key: string,
  path: string,
  contentType: string
) =>
  Effect.gen(function* uploading() {
    const { url } = yield* call(presignUrl, {
      bucket,
      content_type: contentType,
      expires_in_seconds: 3600,
      key,
      method: "PUT",
    });
    const { size } = yield* Effect.promise(async () => await stat(path));
    const response = yield* Effect.tryPromise({
      catch: (error) =>
        new StorageTroubleError(
          `storage did not take ${key}: ${String(error)}`
        ),
      try: async () =>
        await fetch(url, {
          body: Readable.toWeb(createReadStream(path)) as ReadableStream,
          duplex: "half",
          headers: {
            "content-length": String(size),
            "content-type": contentType,
          },
          method: "PUT",
        }),
    });
    if (!response.ok) {
      const said = yield* Effect.promise(
        async () => await response.text().catch(() => "")
      );
      return yield* Effect.fail(
        new StorageTroubleError(
          `storage answered ${response.status} to ${key}: ${said.slice(0, 200)}`
        )
      );
    }
    return size;
  });
