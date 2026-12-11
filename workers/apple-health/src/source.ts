// Where an export's bytes come from: an object in iii's storage worker, streamed from a signed
// GET (never storage::getObject, which stops at 10 MiB), or a file on this machine. Opening checks
// the source is there, so a wrong key or path fails the call that asked; reading streams it.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

import { Effect, Schema, Stream } from "effect";
import { call, defineFunction } from "iii-effect";

import { ImportRefused } from "./contracts.ts";

// iii's storage worker, as far as this worker uses it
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

/** Reading the export failed after it was opened. */
export class ReadFailed extends Schema.TaggedError<ReadFailed>()("ReadFailed", {
  reason: Schema.String,
}) {}

export interface Source {
  readonly from: "object" | "path";
  /** The file's name without its folder: all of it that may be logged. */
  readonly file: string;
  readonly size: number | undefined;
  readonly bytes: Stream.Stream<Uint8Array, ReadFailed>;
}

const CHUNK = 64 * 1024;
const SIGNED_SECONDS = 3600;

const codeOf = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return "an error";
  }
  if ("code" in error) {
    return String(error.code);
  }
  // fetch fails with a TypeError whose cause says why (ECONNREFUSED, ENOTFOUND).
  return error.cause instanceof Error ? codeOf(error.cause) : error.name;
};

export const openPath = (file: string) =>
  Effect.gen(function* openFile() {
    if (!path.isAbsolute(file)) {
      return yield* new ImportRefused({
        reason: "The path must be absolute, on the machine the worker runs on.",
      });
    }
    // Never the path in a message: it lands on the wide event.
    const info = yield* Effect.tryPromise({
      catch: (error) =>
        new ImportRefused({
          reason: `No file at the path given (${codeOf(error)}).`,
        }),
      try: async () => await stat(file),
    });
    if (!info.isFile()) {
      return yield* new ImportRefused({
        reason: "The path given is not a file.",
      });
    }
    const source: Source = {
      bytes: Stream.fromAsyncIterable<Uint8Array, ReadFailed>(
        createReadStream(file, { highWaterMark: CHUNK }),
        (cause) =>
          new ReadFailed({
            reason: `The file could not be read (${codeOf(cause)}).`,
          })
      ),
      file: path.basename(file),
      from: "path",
      size: info.size,
    };
    return source;
  });

export const openObject = (bucket: string, key: string) =>
  Effect.gen(function* openStored() {
    const signed = yield* call(presignUrl, {
      bucket,
      expires_in_seconds: SIGNED_SECONDS,
      key,
      method: "GET",
    });
    const response = yield* Effect.tryPromise({
      catch: (error) =>
        new ImportRefused({
          reason: `The storage worker's signed address could not be fetched (${codeOf(error)}).`,
        }),
      try: async () => await fetch(signed.url),
    });
    if (!response.ok || response.body === null) {
      yield* Effect.promise(async () => {
        await response.body?.cancel();
      });
      return yield* new ImportRefused({
        reason: `The storage worker answered ${response.status} for that object.`,
      });
    }
    const length = Number(response.headers.get("content-length"));
    const source: Source = {
      bytes: Stream.fromAsyncIterable<Uint8Array, ReadFailed>(
        response.body,
        (cause) =>
          new ReadFailed({
            reason: `The object stopped arriving from the storage worker (${codeOf(cause)}).`,
          })
      ),
      file: path.basename(key),
      from: "object",
      size: Number.isFinite(length) && length > 0 ? length : undefined,
    };
    return source;
  });
