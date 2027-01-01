// Where an export's bytes come from: an object in iii's storage worker, read through storage's own
// functions. `storage::headObject` gives its size and version when the import starts, so a wrong
// bucket or key fails the call that asked; `storage::getObject` then reads it in ranges, one
// after the other, each well under the 10 MiB a call may return. Nothing is fetched by URL and
// nothing is read from this machine's disk.
import { Effect, Schedule, Schema, Stream } from "effect";
import type { Duration } from "effect";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import { getObject, headObject } from "iii-effect-adapters/storage";
import { storageError } from "iii-effect-adapters/storage-error";

import { shortHash } from "./apple.ts";
import { ImportRefused } from "./contracts.ts";

// iii's storage worker, as far as this worker uses it
// (https://github.com/iii-hq/workers/tree/main/storage).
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

/** What storage's codes mean, in words a person can act on. */
const STORAGE_CODES: ReadonlyMap<string, string> = new Map([
  [
    "INVALID_KEY",
    "storage refuses that key (a . or .. segment, or a name it keeps for itself).",
  ],
  ["OBJECT_NOT_FOUND", "No object at that bucket and key."],
  ["UNKNOWN_BUCKET", "storage has no bucket by that name."],
]);

/** The one bucket exports are read from: APPLE_HEALTH_BUCKET in the environment, else `files`. */
const exportBucket = () => {
  const named = process.env.APPLE_HEALTH_BUCKET;
  return named === undefined || named === "" ? "files" : named;
};

/** Why storage refused to open an object, never with the bucket or key in it. */
const refusal = (error: CallFailed) => {
  if (error.code === "function_not_found") {
    return new ImportRefused({
      reason:
        "iii's storage worker is not on this engine; add it with iii call compose::add worker=storage.",
    });
  }
  const { code } = storageError(error);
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
    // Before storage is asked anything: what another bucket holds is not said.
    if (bucket !== exportBucket()) {
      return yield* new ImportRefused({
        reason:
          "Exports are read from one bucket only, which whoever runs the engine names in APPLE_HEALTH_BUCKET (files unless set).",
      });
    }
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
              reason: `storage::getObject failed after four attempts (${storageError(failed).code}).`,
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
