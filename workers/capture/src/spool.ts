import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import path from "node:path";

import { Config, Effect } from "effect";

import { CaptureError } from "./contracts.ts";
import { openPrivateFile, responseDirectory } from "./response-store.ts";

const unavailable = () => new CaptureError({ reason: "unavailable" });
const invalid = () => new CaptureError({ reason: "invalid" });

const directory = Effect.gen(function* spoolDirectory() {
  const folder = yield* Config.String("CAPTURE_SPOOL_DIR").pipe(
    Config.withDefault("")
  );
  return folder.trim() ? path.resolve(folder.trim()) : yield* responseDirectory;
});

// Hash while receiving. The object key needs the digest before storage can sign a PUT.
const receive = async (
  req: IncomingMessage,
  length: number,
  file: FileHandle,
  source: AsyncIterable<unknown>
) => {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of source) {
    if (!Buffer.isBuffer(chunk) || size + chunk.length > length) {
      throw invalid();
    }
    size += chunk.length;
    hash.update(chunk);
    try {
      await file.writeFile(chunk);
    } catch {
      throw unavailable();
    }
  }
  if (!req.complete || size !== length) {
    throw invalid();
  }
  return hash.digest("hex");
};

export interface Recording {
  readonly byteLength: number;
  readonly sha256: string;
  readonly readAt: (offset: number, length: number) => Promise<Buffer>;
  readonly body: () => AsyncIterable<Uint8Array>;
}

const recording = (
  file: FileHandle,
  byteLength: number,
  sha256: string
): Recording => {
  const readAt = async (offset: number, length: number) => {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, offset);
    if (bytesRead !== length) {
      throw unavailable();
    }
    return buffer;
  };
  return {
    byteLength,
    sha256,
    readAt,
    async *body() {
      const chunk = 64 * 1024;
      for (let offset = 0; offset < byteLength; offset += chunk) {
        yield readAt(offset, Math.min(chunk, byteLength - offset));
      }
    },
  };
};

/** Keep `length` bytes of `req` in a private file: all of it, or what `source` still gives. */
export const spool = (
  req: IncomingMessage,
  length: number,
  // An early disk failure must leave the socket open long enough to answer 503.
  source: AsyncIterable<unknown> = req.iterator({ destroyOnReturn: false })
) =>
  Effect.gen(function* spoolRecording() {
    const folder = yield* directory.pipe(Effect.mapError(unavailable));
    const file = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => await openPrivateFile(folder),
        catch: unavailable,
      }),
      (handle) =>
        Effect.tryPromise({
          try: async () => {
            await handle.close();
          },
          catch: unavailable,
        }).pipe(
          Effect.catch(() =>
            Effect.logWarning("Could not close a temporary recording.")
          )
        )
    );
    const digest = yield* Effect.tryPromise({
      try: async () => await receive(req, length, file, source),
      catch: (error) => (error instanceof CaptureError ? error : invalid()),
    });
    return recording(file, length, digest);
  });
