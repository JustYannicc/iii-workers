// Signed uploads for media and Takeout files. Only the storage worker chooses the destination.
// https://github.com/iii-hq/workers/tree/main/storage
import { ServiceUnavailable } from "connect/contracts";
import { ServiceRefused } from "connect/service";
import { Effect, Option, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

export const presignUrl = defineFunction({
  description: "A signed address for one object (iii's storage worker).",
  id: "storage::presignUrl",
  input: Schema.Struct({
    bucket: Schema.String,
    content_type: Schema.String,
    expires_in_seconds: Schema.Int,
    key: Schema.String,
    method: Schema.Literal("PUT"),
  }),
  output: Schema.Struct({ url: Schema.String }),
});

const SIGNED_SECONDS = 3600;

const storageAway = (reason: string) =>
  new ServiceUnavailable({ reason, service: "storage" });

// What stops a call to storage that trying again would not change, with the status it means: a
// rule of the engine's, or storage's own refusal of the request.
const REFUSED = new Map([
  ["denied", 403],
  ["held", 403],
  ["FORBIDDEN", 403],
  ["invalid_input", 400],
  ["UNKNOWN_BUCKET", 404],
  ["INVALID_KEY", 400],
  ["INVALID_PRESIGN_PARAMS", 400],
  ["PRESIGN_UNSUPPORTED", 400],
  ["CONFIG_ERROR", 400],
]);

const StorageError = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.String,
    stage: Schema.optionalKey(Schema.String),
  })
);
const decodeStorageError = Schema.decodeUnknownOption(StorageError);

/**
 * Storage's own code for a failed call, with the stage a bucket failed at. iii's storage worker
 * answers every error as `invocation_failed` with its JSON (`{"code":"UNKNOWN_BUCKET",…}`) in
 * the message, after a prefix; else the call's own code.
 */
const storageError = (failed: CallFailed) => {
  const json = failed.message.indexOf("{");
  return Option.getOrElse(
    json === -1
      ? Option.none()
      : decodeStorageError(failed.message.slice(json)),
    () => ({ code: failed.code })
  );
};

/**
 * The status a failure of storage's means when trying again would not change it. A configured
 * bucket storage could not build (BUCKET_UNAVAILABLE) is fixed in its settings or its
 * credentials (stages config and auth). At the stages endpoint (no worker serves it yet) and
 * secrets (which is also the secrets worker not answering, and storage tries again itself), it
 * can be waited out.
 */
const refusedAs = (error: {
  readonly code: string;
  readonly stage?: string;
}) => {
  if (error.code !== "BUCKET_UNAVAILABLE") {
    return REFUSED.get(error.code);
  }
  return WAITED_OUT.has(error.stage ?? "") ? undefined : 400;
};

// The stages of a bucket storage could not build that clear by themselves.
const WAITED_OUT = new Set(["endpoint", "secrets"]);

// A status storage answers the upload with that says to wait, not to change anything.
const WAIT = new Set([408, 429]);

/** Storage saying no, which a caller fixes (the exportBucket setting, a rule), not waits out. */
const storageRefused = (reason: string, status: number) =>
  new ServiceRefused({ reason, service: "storage", status });

export interface Target {
  readonly bucket: string;
  readonly key: string;
  readonly contentType: string;
}

export const uploadAddress = (target: Target) =>
  call(presignUrl, {
    bucket: target.bucket,
    content_type: target.contentType,
    expires_in_seconds: SIGNED_SECONDS,
    key: target.key,
    method: "PUT",
  }).pipe(
    Effect.mapError((failure) => {
      const error = storageError(failure);
      const status = refusedAs(error);
      const said = `storage gave no upload address (${error.code})`;
      return status === undefined
        ? storageAway(said)
        : storageRefused(said, status);
    })
  );

export const upload = (
  url: string,
  target: Target,
  size: number,
  body: Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>
) =>
  Effect.gen(function* uploadFile() {
    const sent = yield* Effect.tryPromise({
      catch: () => storageAway("the copy could not be sent to storage"),
      try: async (signal) => {
        const response = await fetch(url, {
          body,
          duplex: "half",
          headers: {
            "Content-Length": String(size),
            "Content-Type": target.contentType,
          },
          method: "PUT",
          redirect: "manual",
          signal,
        });
        await response.body?.cancel();
        return response;
      },
    });
    if (!sent.ok) {
      const said = `storage answered the copy with ${sent.status}`;
      return yield* sent.status < 500 && !WAIT.has(sent.status)
        ? storageRefused(said, sent.status)
        : storageAway(said);
    }
  });
