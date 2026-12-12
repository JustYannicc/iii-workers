// Files go through iii's storage worker, never through a call's arguments or answer: a write names
// a file by its bucket and key, and messages::attachments::get puts what someone sent into a
// bucket and says where. The hub moves the bytes between storage and a backend, which takes and
// gives them base64. Storage takes and gives at most 10 MiB in one call through the engine
// (storage::putObject, storage::getObject), which bounds mostFileMegabytes.
// https://github.com/iii-hq/workers/tree/main/storage
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import { Refused } from "./model.ts";
import { StoredFile } from "./operations.ts";
import type { FileShown } from "./operations.ts";
import { note } from "./route.ts";
import { settings } from "./settings.ts";
import { differs } from "./shown.ts";

// The storage worker's functions, as far as the hub uses them.
export const getObject = defineFunction({
  description: "Read an object (iii's storage worker).",
  id: "storage::getObject",
  input: StoredFile,
  output: Schema.Struct({ body_base64: Schema.String }),
});
export const putObject = defineFunction({
  description: "Write an object (iii's storage worker).",
  id: "storage::putObject",
  input: Schema.Struct({
    body_base64: Schema.String,
    bucket: Schema.String,
    content_type: Schema.String,
    key: Schema.String,
  }),
  output: Schema.Struct({}),
});

const STORAGE = "storage";
const MIB = 1_048_576;

/** A failed call to the storage worker, in the model's words. */
const refusedBy = (failed: CallFailed) =>
  new Refused({
    backend: STORAGE,
    reason:
      failed.code === "function_not_found"
        ? "iii's storage worker is not on this engine: add it (iii call compose::add worker=storage)"
        : `${failed.code}: ${failed.message}`.slice(0, 300),
  });

const bytesIn = (megabytes: number) => megabytes * MIB;

/** The most bytes the hub moves between storage and a backend. */
export const mostBytes = settings.get.pipe(
  Effect.map(({ mostFileMegabytes }) => bytesIn(mostFileMegabytes))
);

const tooLarge = (size: number, most: number) =>
  new Refused({
    backend: STORAGE,
    reason: `the file is ${size} bytes, more than the ${most} the hub moves (setting mostFileMegabytes)`,
  });

/**
 * The bytes of a file a write sends, as a backend takes them: only from a bucket of fileBuckets,
 * only up to mostFileMegabytes, and only when storage has it at the size the call shows, so the
 * file sent is the one the person read about. `field` names it in a refusal.
 */
export const bytesOf = (shown: typeof FileShown.Type, field: string) =>
  Effect.gen(function* reading() {
    const { fileBuckets, mostFileMegabytes } = yield* settings.get;
    const most = bytesIn(mostFileMegabytes);
    const { bucket, key } = shown.file;
    if (!fileBuckets.includes(bucket)) {
      return yield* new Refused({
        backend: STORAGE,
        reason: `files are sent from the buckets ${fileBuckets.join(", ")} only (setting fileBuckets)`,
      });
    }
    // A file said to be too large is refused before it is read.
    if (shown.size_bytes > most) {
      return yield* tooLarge(shown.size_bytes, most);
    }
    const { body_base64 } = yield* call(getObject, shown.file).pipe(
      Effect.mapError(refusedBy)
    );
    const size = Buffer.byteLength(body_base64, "base64");
    yield* differs(
      `${bucket}/${key}`,
      `${field}.size_bytes`,
      String(shown.size_bytes),
      String(size)
    );
    yield* note({ file_bytes: size, file_type: shown.mime_type });
    return {
      base64: body_base64,
      file_name: shown.file_name,
      mime_type: shown.mime_type,
    };
  });

/**
 * Puts a file a backend handed over into the bucket of the bucket setting and says where. Its key
 * comes from the attachment's id, so fetching the same attachment again replaces it.
 */
export const keep = (
  attachment: string,
  fetched: { readonly base64: string; readonly mime_type?: string }
) =>
  Effect.gen(function* keeping() {
    const { bucket } = yield* settings.get;
    const key = `attachments/${createHash("sha256").update(attachment).digest("hex")}`;
    yield* call(putObject, {
      body_base64: fetched.base64,
      bucket,
      content_type: fetched.mime_type ?? "application/octet-stream",
      key,
    }).pipe(Effect.mapError(refusedBy));
    return { bucket, key };
  });
