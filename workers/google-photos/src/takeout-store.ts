// One file of a Takeout archive copied into iii's storage worker: its data read from the archive
// in ranges, unpacked as it goes (Takeout stores or deflates each file), and sent to a signed
// upload address storage gives, so the bytes never pass through a function's input or output.
// The copy is checked against the archive's own size and CRC-32 of the file.
// https://github.com/iii-hq/workers/tree/main/storage
import { crc32 } from "node:zlib";

import { ServiceUnavailable } from "connect/contracts";
import { ServiceRefused } from "connect/service";
import { Effect, Option, Ref, Schema, Stream } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker, CallFailed } from "iii-effect";

import { PAGE_BYTES } from "./takeout-zip.ts";
import type { Entry, Ranges } from "./takeout-zip.ts";
import { UnreadableArchive } from "./unreadable-archive.ts";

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

export const deleteObject = defineFunction({
  description: "Deletes one object (iii's storage worker).",
  id: "storage::deleteObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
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

/** What went wrong with the file itself while it streamed, as opposed to sending it. */
interface Verdict {
  wrong: string | null;
}

/** A stream that notes in `verdict` when the one it reads from fails, then fails the same. */
const watched = (
  stream: ReadableStream<Uint8Array>,
  verdict: Verdict,
  reason: string
) => {
  const reader = stream.getReader();
  // Once the reader of this stream has cancelled it, a read finishing late is nobody's fault.
  const state = { cancelled: false };
  return new ReadableStream<Uint8Array>({
    cancel: async (cause) => {
      state.cancelled = true;
      await reader.cancel(cause);
    },
    pull: async (controller) => {
      if (state.cancelled) {
        return;
      }
      try {
        const next = await reader.read();
        if (next.done) {
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      } catch (error) {
        if (!state.cancelled) {
          verdict.wrong ??= reason;
          controller.error(error);
        }
      }
    },
  });
};

/** The entry's data, unpacked, as a web stream; the first failure of a read is kept in `failed`. */
const unpacked = <E, R>(
  archive: Ranges<E, R>,
  entry: Entry,
  start: number,
  failed: Ref.Ref<Option.Option<E | UnreadableArchive>>,
  verdict: Verdict
) =>
  Effect.gen(function* stream() {
    const end = start + entry.compressed;
    const offsets = Array.from(
      { length: Math.ceil(entry.compressed / PAGE_BYTES) },
      (_, index) => start + index * PAGE_BYTES
    );
    const raw = yield* Stream.fromIterable(offsets).pipe(
      Stream.mapEffect((offset) =>
        archive.read(offset, Math.min(PAGE_BYTES, end - offset))
      ),
      Stream.tapError((failure) => Ref.set(failed, Option.some(failure))),
      Stream.toReadableStreamEffect()
    );
    return entry.method === 8
      ? watched(
          raw.pipeThrough(new DecompressionStream("deflate-raw")),
          verdict,
          "a file could not be unpacked"
        )
      : raw;
  });

/**
 * Holds the copy to the archive as it streams: no more bytes than the archive says, and at the
 * end exactly that many with its CRC-32. Otherwise the upload fails before storage keeps it.
 */
const checked = (entry: Entry, verdict: Verdict) => {
  const seen = { bytes: 0, crc: 0 };
  return new TransformStream<Uint8Array, Uint8Array>({
    flush: (controller) => {
      if (seen.bytes !== entry.size || seen.crc !== entry.crc32) {
        verdict.wrong ??=
          "a file unpacked to other bytes than the archive says it holds";
        controller.error(new Error(verdict.wrong));
      }
    },
    transform: (chunk, controller) => {
      seen.bytes += chunk.length;
      if (seen.bytes > entry.size) {
        verdict.wrong ??= "a file unpacked to more bytes than the archive says";
        controller.error(new Error(verdict.wrong));
        return;
      }
      seen.crc = crc32(chunk, seen.crc);
      controller.enqueue(chunk);
    },
  });
};

/** Copies a stored or deflated entry, whose data starts at `start`, to `target` in storage. */
export const copyEntry = <E, R>(
  archive: Ranges<E, R>,
  entry: Entry,
  start: number,
  target: Target
) =>
  Effect.gen(function* copy() {
    const { url } = yield* call(presignUrl, {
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
    const failed = yield* Ref.make(Option.none<E | UnreadableArchive>());
    const verdict: Verdict = { wrong: null };
    const body = yield* unpacked(archive, entry, start, failed, verdict);
    const sent = yield* Effect.tryPromise({
      catch: () => storageAway("the copy could not be sent to storage"),
      try: async (signal) =>
        await fetch(url, {
          body: body.pipeThrough(checked(entry, verdict)),
          // A body that is a stream is sent as it is read.
          duplex: "half",
          headers: {
            "Content-Length": String(entry.size),
            "Content-Type": target.contentType,
          },
          method: "PUT",
          signal,
        }),
    }).pipe(
      // A failed read of the archive, or a file that is not what the archive says, explains a
      // send that failed better than the send does; a file that is wrong is not left behind.
      Effect.catch(
        (
          error
        ): Effect.Effect<
          never,
          E | UnreadableArchive | ServiceUnavailable,
          IIIWorker
        > =>
          Ref.get(failed).pipe(
            Effect.flatMap(
              (
                first
              ): Effect.Effect<
                never,
                E | UnreadableArchive | ServiceUnavailable,
                IIIWorker
              > => {
                if (Option.isSome(first)) {
                  return Effect.fail(first.value);
                }
                if (verdict.wrong === null) {
                  return Effect.fail(error);
                }
                return call(deleteObject, {
                  bucket: target.bucket,
                  key: target.key,
                }).pipe(
                  Effect.ignore,
                  Effect.andThen(
                    Effect.fail(
                      new UnreadableArchive({ reason: verdict.wrong })
                    )
                  )
                );
              }
            )
          )
      )
    );
    if (!sent.ok) {
      const said = `storage answered the copy with ${sent.status}`;
      return yield* sent.status < 500 && !WAIT.has(sent.status)
        ? storageRefused(said, sent.status)
        : storageAway(said);
    }
    return { bucket: target.bucket, bytes: entry.size, key: target.key };
  });
