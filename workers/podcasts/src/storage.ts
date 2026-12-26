// iii's `storage` worker, as far as copies of episodes need it. The bytes go to it by a signed
// address, from this host's disk, so they never cross the engine.
import { openAsBlob } from "node:fs";

import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { isNotInStorage } from "iii-effect-adapters/storage-error";

const Place = { bucket: Schema.String, key: Schema.String } as const;

const presignUrl = defineFunction({
  description: "A signed address for one object (iii's storage worker).",
  id: "storage::presignUrl",
  input: Schema.Struct({
    ...Place,
    content_type: Schema.optionalKey(Schema.String),
    expires_in_seconds: Schema.Int,
    method: Schema.Literals(["GET", "PUT"]),
  }),
  output: Schema.Struct({ expires_at: Schema.String, url: Schema.String }),
});

const headObject = defineFunction({
  description: "An object's size and type (iii's storage worker).",
  id: "storage::headObject",
  input: Schema.Struct(Place),
  output: Schema.Struct({ size: Schema.Int }),
});

const deleteObject = defineFunction({
  description: "Delete one object (iii's storage worker).",
  id: "storage::deleteObject",
  input: Schema.Struct(Place),
  output: Schema.Struct({}),
});

/** Storage did not take the file. What it said may hold the signed address, so it is not kept. */
export class NotStored extends Schema.TaggedError<NotStored>()("NotStored", {
  status: Schema.optionalKey(Schema.Int),
}) {}

/** Whether storage would take a file: it runs, and has the bucket. */
export const canStore = (bucket: string, prefix: string) =>
  call(presignUrl, {
    bucket,
    content_type: "audio/mpeg",
    expires_in_seconds: 60,
    key: `${prefix}asked`,
    method: "PUT",
  }).pipe(
    Effect.asVoid,
    Effect.mapError(() => new NotStored({}))
  );

/** Whether a file is there. Any other failure is storage's own, and says nothing of the file. */
export const isThere = (at: {
  readonly bucket: string;
  readonly key: string;
}) =>
  call(headObject, at).pipe(
    Effect.as(true),
    Effect.catchIf(isNotInStorage, () => Effect.succeed(false)),
    Effect.mapError(() => new NotStored({}))
  );

/** Deletes a file; one that is not there, or whose bucket is gone, is deleted. */
export const erase = (at: { readonly bucket: string; readonly key: string }) =>
  call(deleteObject, at).pipe(
    Effect.asVoid,
    Effect.catchIf(isNotInStorage, () => Effect.void),
    Effect.mapError(() => new NotStored({}))
  );

export const upload = (
  { bucket, key }: { readonly bucket: string; readonly key: string },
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
    }).pipe(Effect.mapError(() => new NotStored({})));
    const { ok, status } = yield* Effect.tryPromise({
      catch: () => new NotStored({}),
      try: async (signal) =>
        await fetch(url, {
          body: await openAsBlob(path),
          headers: { "content-type": contentType },
          method: "PUT",
          signal,
        }),
    });
    if (!ok) {
      return yield* new NotStored({ status });
    }
  });
