// Where an export's bytes come from: an object in iii's storage worker, read through storage's own
// functions. `storage::headObject` gives its size and version when the import starts, so a wrong
// bucket or key fails the call that asked; `storage::getObject` then reads it in ranges, one
// after the other, each well under the 10 MiB a call may return. Nothing is fetched by URL and
// nothing is read from this machine's disk.
import { Effect, Option, Schedule, Schema, Stream } from "effect";
import type { Duration } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { shortHash } from "./apple.ts";
import { ImportRefused } from "./contracts.ts";

// iii's storage worker, as far as this worker uses it
// (https://github.com/iii-hq/workers/tree/main/storage).
export const headObject = defineFunction({
  description: "An object's size and version (iii's storage worker).",
  id: "storage::headObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({ etag: Schema.String, size: Schema.Int }),
});

export const getObject = defineFunction({
  description: "A byte range of an object, base64 (iii's storage worker).",
  id: "storage::getObject",
  input: Schema.Struct({
    bucket: Schema.String,
    key: Schema.String,
    length: Schema.Int,
    offset: Schema.Int,
  }),
  output: Schema.Struct({
    body_base64: Schema.String,
    etag: Schema.String,
    length: Schema.Int,
    offset: Schema.Int,
    size: Schema.Int,
  }),
});

/** Reading the export failed after it was opened. */
export class ReadFailed extends Schema.TaggedError<ReadFailed>()("ReadFailed", {
  reason: Schema.String,
}) {}

export interface Source {
  /** A hash of the bucket and key: all of where it came from that is kept or logged. */
  readonly keyHash: string;
  readonly size: number;
  readonly bytes: Stream.Stream<Uint8Array, ReadFailed, IIIWorker>;
  /** `length` bytes from `offset`, in as many ranged reads as that takes. */
  readonly range: (
    offset: number,
    length: number
  ) => Effect.Effect<Uint8Array, ReadFailed, IIIWorker>;
}

/** Bytes per `storage::getObject`: storage's own example size, a fifth of its 10 MiB cap. */
export const CHUNK = 2 * 1024 * 1024;

const decodeStorageError = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String }))
);

/**
 * The storage worker's own code for a failed call, else the call's. Storage's failures all arrive
 * as `invocation_failed`, its error as JSON in the message after a prefix:
 * `handler error: {"code":"OBJECT_NOT_FOUND",…}`.
 */
const storageCode = (error: CallFailed): string => {
  const json = error.message.indexOf("{");
  return Option.match(
    json === -1 ? Option.none() : decodeStorageError(error.message.slice(json)),
    { onNone: () => error.code, onSome: ({ code }) => code }
  );
};

/** What storage's codes mean, in words a person can act on. */
const STORAGE_CODES: ReadonlyMap<string, string> = new Map([
  [
    "INVALID_KEY",
    "storage refuses that key (a . or .. segment, or a name it keeps for itself).",
  ],
  ["OBJECT_NOT_FOUND", "No object at that bucket and key."],
  ["UNKNOWN_BUCKET", "storage has no bucket by that name."],
]);

/** Why storage refused to open an object, never with the bucket or key in it. */
const refusal = (error: CallFailed) => {
  if (error.code === "function_not_found") {
    return new ImportRefused({
      reason:
        "iii's storage worker is not on this engine; add it with iii call compose::add worker=storage.",
    });
  }
  const code = storageCode(error);
  return new ImportRefused({
    reason: STORAGE_CODES.get(code) ?? `storage::headObject failed (${code}).`,
  });
};

export const openObject = (
  bucket: string,
  key: string,
  retryBase: Duration.Input
) =>
  Effect.gen(function* openStored() {
    const head = yield* call(headObject, { bucket, key }).pipe(
      Effect.mapError(refusal)
    );
    const read = (offset: number, length: number) =>
      call(
        getObject,
        { bucket, key, length, offset },
        { timeout: "1 minute" }
      ).pipe(
        Effect.retry({
          schedule: Schedule.exponential(retryBase),
          times: 3,
          while: (error) => error.code !== "function_not_found",
        }),
        Effect.mapError(
          (failed) =>
            new ReadFailed({
              reason: `storage::getObject failed after four attempts (${storageCode(failed)}).`,
            })
        ),
        Effect.flatMap((answer) => {
          if (answer.etag !== head.etag || answer.size !== head.size) {
            return Effect.fail(
              new ReadFailed({
                reason:
                  "The object changed while it was read. Import it again when it is whole; records keep their keys, so nothing is counted twice.",
              })
            );
          }
          if (answer.offset !== offset || answer.length === 0) {
            return Effect.fail(
              new ReadFailed({
                reason: `storage answered another range than the one asked for, at byte ${offset}.`,
              })
            );
          }
          // A Buffer is a Uint8Array: no copy.
          return Effect.succeed<Uint8Array>(
            Buffer.from(answer.body_base64, "base64")
          );
        })
      );
    const bytes = Stream.unfold(0, (offset) =>
      offset >= head.size
        ? Effect.succeed(undefined)
        : read(offset, CHUNK).pipe(
            Effect.map((chunk) => [chunk, offset + chunk.byteLength] as const)
          )
    );
    const range = (offset: number, length: number) =>
      Effect.gen(function* readRange() {
        const end = Math.min(head.size, offset + length);
        const out = new Uint8Array(Math.max(0, end - offset));
        let at = offset;
        while (at < end) {
          const chunk = yield* read(at, Math.min(CHUNK, end - at));
          out.set(chunk.subarray(0, end - at), at - offset);
          at += chunk.byteLength;
        }
        return out;
      });
    const source: Source = {
      bytes,
      keyHash: shortHash(`${bucket}\u0000${key}`),
      range,
      size: head.size,
    };
    return source;
  });
