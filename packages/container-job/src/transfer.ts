import { createWriteStream, openAsBlob } from "node:fs";
import { lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import paths from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

// The storage worker's functions, as far as this worker uses them
// (https://github.com/iii-hq/workers/tree/main/storage).
const presignUrl = defineFunction({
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
const headObject = defineFunction({
  description: "An object's size and type (iii's storage worker).",
  id: "storage::headObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({
    content_type: Schema.String,
    last_modified: Schema.String,
    size: Schema.Int,
  }),
});

const SIGNED_SECONDS = 3600;

interface TransferFailures<E> {
  readonly call: (what: string) => (failed: CallFailed) => E;
  readonly missing: (bucket: string, key: string) => E;
  readonly tooLarge: (size: number, maxBytes: number) => E;
  readonly failed: (message: string) => E;
}

/** Keep the signed addresses inside the transfer. Only object metadata comes back. */
export const makeTransfers = <E>(failure: TransferFailures<E>) =>
  Effect.gen(function* transfers() {
    const context = yield* Effect.context<IIIWorker>();
    const ask = <A, ErrorType>(
      effect: Effect.Effect<A, ErrorType, IIIWorker>
    ) => Effect.provideContext(effect, context);

    const sign = (
      bucket: string,
      key: string,
      method: "GET" | "PUT",
      contentType?: string
    ) => {
      const request = {
        bucket,
        expires_in_seconds: SIGNED_SECONDS,
        key,
        method,
      };
      return ask(
        call(
          presignUrl,
          contentType === undefined
            ? request
            : { ...request, content_type: contentType }
        )
      ).pipe(
        Effect.map((signed) => signed.url),
        Effect.mapError(failure.call("Keeping files"))
      );
    };
    const upload = ({
      bucket,
      contentType,
      key,
      path,
    }: {
      readonly bucket: string;
      readonly key: string;
      readonly path: string;
      readonly contentType: string;
    }) =>
      Effect.gen(function* uploadFile() {
        const { size } = yield* plainFile(path).pipe(
          Effect.mapError(failure.failed)
        );
        const url = yield* sign(bucket, key, "PUT", contentType);
        yield* Effect.tryPromise({
          catch: (error) =>
            failure.failed(
              `The file could not be put into storage: ${error instanceof Error ? error.message : String(error)}`
            ),
          try: async (signal) => {
            const answer = await fetch(url, {
              body: await openAsBlob(path, { type: contentType }),
              headers: {
                "Content-Length": String(size),
                "Content-Type": contentType,
              },
              method: "PUT",
              signal,
            });
            if (!answer.ok) {
              const said = await answer.text();
              throw new Error(
                `storage answered ${answer.status}: ${said.slice(0, 300)}`
              );
            }
          },
        });
      });

    const download = ({
      bucket,
      key,
      maxBytes,
      path,
    }: {
      readonly bucket: string;
      readonly key: string;
      readonly path: string;
      readonly maxBytes: number;
    }) =>
      Effect.gen(function* downloadFile() {
        const head = yield* ask(call(headObject, { bucket, key })).pipe(
          Effect.mapError((failed) =>
            /not.?found|no such/iu.test(`${failed.code} ${failed.message}`)
              ? failure.missing(bucket, key)
              : failure.call("Reading a stored file")(failed)
          )
        );
        if (head.size > maxBytes) {
          return yield* Effect.fail(failure.tooLarge(head.size, maxBytes));
        }
        const url = yield* sign(bucket, key, "GET");
        yield* Effect.tryPromise({
          catch: (error) =>
            failure.failed(
              `The stored file could not be fetched: ${error instanceof Error ? error.message : String(error)}`
            ),
          try: async (signal) => {
            const answer = await fetch(url, { signal });
            if (!answer.ok || answer.body === null) {
              throw new Error(`storage answered ${answer.status}`);
            }
            await pipeline(
              Readable.fromWeb(answer.body),
              createWriteStream(path),
              { signal }
            );
          },
        });
        return { contentType: head.content_type, size: head.size };
      });

    // Only the storage worker saying it is not there means gone: a timeout or a restart of
    // the storage worker must not set a download of gigabytes going again.
    const exists = (bucket: string, key: string) =>
      ask(call(headObject, { bucket, key })).pipe(
        Effect.as(true),
        Effect.catchTag("CallFailed", (failed) =>
          Effect.succeed(
            !/not.?found|no such/iu.test(`${failed.code} ${failed.message}`)
          )
        )
      );

    return { download, exists, upload };
  });

/** Only regular files from a job may be handed to storage. */
export const plainFile = (file: string) =>
  Effect.tryPromise({
    catch: () => "Nothing came out of the container.",
    try: async () => await lstat(file),
  }).pipe(
    Effect.flatMap((info) =>
      info.isFile()
        ? Effect.succeed(info)
        : Effect.fail("What came out of the container is not a plain file.")
    )
  );

const passing = (dataDir: string) => paths.resolve(dataDir, "passing");

/** Called before the worker accepts jobs. Each worker must have its own data directory. */
export const clearScratch = (dataDir: string) =>
  Effect.promise(async () => {
    await rm(passing(dataDir), { force: true, recursive: true });
  });

export const scratch = (dataDir: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const parent = passing(dataDir);
      await mkdir(parent, { recursive: true });
      return await mkdtemp(paths.join(parent, "job-"));
    }),
    (folder) =>
      Effect.promise(async () => {
        await rm(folder, { force: true, recursive: true });
      })
  );
