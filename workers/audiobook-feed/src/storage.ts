// The files live in iii's storage worker; this worker never holds a book. A podcast app's request
// for audio is answered by streaming from a signed GET on storage's own listener, passing the
// app's Range on, so seeking works and nothing is read whole.
import { Effect, Option, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

// The storage worker's functions, as far as this worker uses them
// (https://github.com/iii-hq/workers/tree/main/storage).
export const presignUrl = defineFunction({
  description: "A signed address for one object (iii's storage worker).",
  id: "storage::presignUrl",
  input: Schema.Struct({
    bucket: Schema.String,
    expires_in_seconds: Schema.Int,
    key: Schema.String,
    method: Schema.Literals(["GET", "PUT"]),
  }),
  output: Schema.Struct({ expires_at: Schema.String, url: Schema.String }),
});

export const headObject = defineFunction({
  description: "An object's size and type (iii's storage worker).",
  id: "storage::headObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({
    content_type: Schema.String,
    size: Schema.Int,
  }),
});

const readCode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String }))
);
/** Storage's own words for an object that is not there, or whose bucket is not. */
const MISSING = new Set(["OBJECT_NOT_FOUND", "UNKNOWN_BUCKET"]);

/** Storage's own code, in its JSON message or at the start of it. */
const codeOf = (message: string) =>
  Option.match(readCode(message), {
    onNone: () => /^[A-Z][A-Z_]{2,40}\b/u.exec(message)?.[0] ?? "",
    onSome: ({ code }) => code,
  });

/** Whether storage has an object: `unknown` when it did not answer, or did not say. */
export const isInStorage = (bucket: string, key: string) =>
  call(headObject, { bucket, key }).pipe(
    Effect.as("there" as const),
    Effect.catch(({ message }) =>
      Effect.succeed(
        MISSING.has(codeOf(message))
          ? ("missing" as const)
          : ("unknown" as const)
      )
    )
  );

/** A signed GET of an object, good for a minute: long enough to start a transfer. */
export const signedGet = (bucket: string, key: string) =>
  call(presignUrl, { bucket, expires_in_seconds: 60, key, method: "GET" }).pipe(
    Effect.map(({ url }) => url)
  );

/** The headers of storage's answer a podcast app needs, passed on as they are. */
export const PASSED = [
  "accept-ranges",
  "content-length",
  "content-range",
  "content-type",
  "etag",
  "last-modified",
] as const;
