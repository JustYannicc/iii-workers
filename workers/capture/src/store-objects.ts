// Capture contents as objects in iii's storage worker. Bytes go only through signed addresses,
// straight between this host and the storage worker's listener: the engine carries the bucket,
// an opaque key and the signed address, never text or audio. Keys hold no person's words: they
// are the hash of the capture id and the hash of the content, so two different contents for one
// id can never land on one key.
import { createHash } from "node:crypto";

import { Duration, Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { sampleAccumulator } from "./sample.ts";
import type { SampleResult } from "./sample.ts";
import type { Recording } from "./spool.ts";
import type { ObjectRef } from "./store-record.ts";

const SIGNED_SECONDS = 900;
const CALL_TIMEOUT = Duration.seconds(15);
/** Long enough for 256 MiB on a slow link; a stuck transfer fails rather than hangs. */
const TRANSFER_TIMEOUT = Duration.minutes(10);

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

export const deleteObject = defineFunction({
  description: "Delete an object (iii's storage worker).",
  id: "storage::deleteObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

/** Why a transfer failed, without the address (it is signed) or the content. */
export class TransferFailed extends Schema.TaggedError<TransferFailed>()(
  "TransferFailed",
  {
    reason: Schema.Literals(["not_found", "failed", "mismatch"]),
    status: Schema.optional(Schema.Int),
  }
) {}

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** The ref `bytes` will be kept under, for the capture `id`, as `kind`. */
export const refOf = (
  id: string,
  kind: "text" | "wav",
  bytes: Uint8Array | Recording
): ObjectRef => {
  const digest = bytes instanceof Uint8Array ? sha256(bytes) : bytes.sha256;
  return {
    bytes: bytes.byteLength,
    key: `captures/${sha256(new TextEncoder().encode(id))}/${kind}-${digest}`,
    sha256: digest,
  };
};

const CONTENT_TYPES = { text: "text/plain; charset=utf-8", wav: "audio/wav" };

const sign = (request: typeof presignUrl.input.Type) =>
  call(presignUrl, request, { timeout: CALL_TIMEOUT }).pipe(
    Effect.map((signed) => signed.url)
  );

const transfer = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({
    catch: (error) =>
      error instanceof TransferFailed
        ? error
        : new TransferFailed({ reason: "failed" }),
    try: run,
  }).pipe(
    Effect.timeoutOrElse({
      duration: TRANSFER_TIMEOUT,
      orElse: () => Effect.fail(new TransferFailed({ reason: "failed" })),
    })
  );

/** Put `bytes` at `ref` through a signed PUT. */
export const putObject = (
  bucket: string,
  kind: "text" | "wav",
  ref: ObjectRef,
  bytes: Uint8Array | Recording
): Effect.Effect<void, CallFailed | TransferFailed, IIIWorker> =>
  Effect.gen(function* put() {
    const contentType = CONTENT_TYPES[kind];
    const url = yield* sign({
      bucket,
      content_type: contentType,
      expires_in_seconds: SIGNED_SECONDS,
      key: ref.key,
      method: "PUT",
    });
    yield* transfer(async (signal) => {
      const answer = await fetch(url, {
        body: bytes instanceof Uint8Array ? bytes : bytes.body(),
        duplex: "half",
        headers: {
          "Content-Length": String(bytes.byteLength),
          "Content-Type": contentType,
        },
        method: "PUT",
        signal,
      });
      // The answer's body may echo what was sent; it is read only to free the connection.
      await answer.arrayBuffer();
      if (!answer.ok) {
        throw new TransferFailed({ reason: "failed", status: answer.status });
      }
    });
  });

/** The bytes at `ref` through a signed GET, refused unless they are exactly what was kept. */
export const getObject = (
  bucket: string,
  ref: ObjectRef
): Effect.Effect<Uint8Array, CallFailed | TransferFailed, IIIWorker> =>
  Effect.gen(function* get() {
    const url = yield* sign({
      bucket,
      expires_in_seconds: SIGNED_SECONDS,
      key: ref.key,
      method: "GET",
    });
    return yield* transfer(async (signal) => {
      const answer = await fetch(url, { signal });
      if (!answer.ok) {
        await answer.arrayBuffer();
        throw new TransferFailed({
          reason: answer.status === 404 ? "not_found" : "failed",
          status: answer.status,
        });
      }
      const declared = Number(answer.headers.get("content-length") ?? "-1");
      if (declared > ref.bytes) {
        await answer.body?.cancel();
        throw new TransferFailed({ reason: "mismatch" });
      }
      const bytes = new Uint8Array(await answer.arrayBuffer());
      if (bytes.byteLength !== ref.bytes || sha256(bytes) !== ref.sha256) {
        throw new TransferFailed({ reason: "mismatch" });
      }
      return bytes;
    });
  });

/**
 * Read the object at `ref` back from storage without keeping it, and answer the length and digest
 * of what came. Fails unless they are exactly what was kept.
 */
export const readBack = (
  bucket: string,
  ref: ObjectRef
): Effect.Effect<
  { readonly bytes: number; readonly sha256: string },
  CallFailed | TransferFailed,
  IIIWorker
> =>
  Effect.gen(function* readObjectBack() {
    const url = yield* sign({
      bucket,
      expires_in_seconds: SIGNED_SECONDS,
      key: ref.key,
      method: "GET",
    });
    return yield* transfer(async (signal) => {
      const answer = await fetch(url, { cache: "no-store", signal });
      if (!answer.ok || answer.body === null) {
        await answer.body?.cancel();
        throw new TransferFailed({
          reason: answer.status === 404 ? "not_found" : "failed",
          status: answer.status,
        });
      }
      const digest = createHash("sha256");
      let bytes = 0;
      for await (const value of answer.body) {
        const chunk = Schema.decodeUnknownSync(Schema.Uint8Array)(value);
        bytes += chunk.byteLength;
        if (bytes > ref.bytes) {
          throw new TransferFailed({ reason: "mismatch" });
        }
        digest.update(chunk);
      }
      const found = digest.digest("hex");
      if (bytes !== ref.bytes || found !== ref.sha256) {
        throw new TransferFailed({ reason: "mismatch" });
      }
      return { bytes, sha256: found };
    });
  });

/** Stream a text object through a bounded decoder and verify all its bytes before success. */
export const writeVerifiedText = (
  bucket: string,
  ref: ObjectRef,
  write: (text: string) => void | Promise<void>,
  preserveBOM = false
): Effect.Effect<void, CallFailed | TransferFailed, IIIWorker> =>
  Effect.gen(function* streamText() {
    if (!Number.isSafeInteger(ref.bytes) || ref.bytes < 0) {
      return yield* Effect.fail(new TransferFailed({ reason: "mismatch" }));
    }
    const url = yield* sign({
      bucket,
      expires_in_seconds: SIGNED_SECONDS,
      key: ref.key,
      method: "GET",
    });
    yield* transfer(async (signal) => {
      const answer = await fetch(url, { signal });
      if (!answer.ok) {
        await answer.body?.cancel();
        throw new TransferFailed({
          reason: answer.status === 404 ? "not_found" : "failed",
          status: answer.status,
        });
      }
      const declaredHeader = answer.headers.get("content-length");
      if (declaredHeader !== null) {
        const declared = Number(declaredHeader);
        if (!Number.isSafeInteger(declared) || declared !== ref.bytes) {
          await answer.body?.cancel();
          throw new TransferFailed({ reason: "mismatch" });
        }
      }
      if (answer.body === null) {
        throw new TransferFailed({ reason: "mismatch" });
      }

      const digest = createHash("sha256");
      const decoder = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: preserveBOM,
      });
      let bytesRead = 0;
      try {
        for await (const value of answer.body) {
          const chunk = Schema.decodeUnknownSync(Schema.Uint8Array)(value);
          digest.update(chunk);
          bytesRead += chunk.byteLength;
          if (bytesRead > ref.bytes) {
            throw new TransferFailed({ reason: "mismatch" });
          }
          for (let offset = 0; offset < chunk.byteLength; offset += 64 * 1024) {
            const view = chunk.subarray(
              offset,
              Math.min(chunk.byteLength, offset + 64 * 1024)
            );
            let text: string;
            try {
              text = decoder.decode(view, { stream: true });
            } catch {
              throw new TransferFailed({ reason: "mismatch" });
            }
            if (text.length > 0) {
              // oxlint-disable-next-line no-await-in-loop -- keep storage reads backpressured by the sink.
              await write(text);
            }
          }
        }
        let final: string;
        try {
          final = decoder.decode();
        } catch {
          throw new TransferFailed({ reason: "mismatch" });
        }
        if (final.length > 0) {
          await write(final);
        }
      } catch (error) {
        if (error instanceof TransferFailed) {
          throw error;
        }
        throw new TransferFailed({ reason: "failed" });
      }

      if (bytesRead !== ref.bytes || digest.digest("hex") !== ref.sha256) {
        throw new TransferFailed({ reason: "mismatch" });
      }
    });
  });

/**
 * Read and verify a text object's bounded UTF-8 sample without buffering the whole object.
 * The byte count and SHA-256 still cover every byte in storage.
 */
export const getSampleInfo = (
  bucket: string,
  ref: ObjectRef
): Effect.Effect<SampleResult, CallFailed | TransferFailed, IIIWorker> =>
  Effect.gen(function* sample() {
    const collected = sampleAccumulator();

    // Samples preserve all code units. Original reads retain the legacy decoder’s BOM handling.
    yield* writeVerifiedText(
      bucket,
      ref,
      (text) => {
        collected.add(text);
      },
      true
    );
    return collected.finish();
  });

export const getSample = (bucket: string, ref: ObjectRef) =>
  getSampleInfo(bucket, ref).pipe(Effect.map(({ text }) => text));

/** Delete the object at `key`; used only for a losing writer's own content. */
export const removeObject = (bucket: string, key: string) =>
  call(deleteObject, { bucket, key }, { timeout: CALL_TIMEOUT });
