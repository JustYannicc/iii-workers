// Files go through iii's storage worker, never through a function's answer: a download is put
// into a bucket with a signed PUT, and a stored file to be put into words is fetched with a
// signed GET. The bytes stream between this host's disk and the storage worker's listener;
// only the signed address crosses the engine. Downloads live under `downloads/` in the
// bucket, and only those are swept away after `keepFileHours`.
import { createReadStream, createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import {
  Context,
  Duration,
  Effect,
  Layer,
  Result,
  Schedule,
  Schema,
} from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { reporter } from "./repeating.ts";
import type { Failed } from "./repeating.ts";
import { settings } from "./settings.ts";
import { Trouble } from "./trouble.ts";

/** Where media::download puts files, inside the bucket. The sweep touches nothing else. */
export const DOWNLOADS = "downloads/";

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
export const listObjects = defineFunction({
  description: "Objects under a prefix (iii's storage worker).",
  id: "storage::listObjects",
  input: Schema.Struct({
    bucket: Schema.String,
    cursor: Schema.optionalKey(Schema.String),
    limit: Schema.Int,
    prefix: Schema.String,
  }),
  output: Schema.Struct({
    next_cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
    objects: Schema.Array(
      Schema.Struct({
        key: Schema.String,
        last_modified: Schema.String,
        size: Schema.Int,
      })
    ),
  }),
});
export const deleteObject = defineFunction({
  description: "Delete an object (iii's storage worker).",
  id: "storage::deleteObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

export interface StoredInfo {
  readonly size: number;
  readonly contentType: string;
}

export class Storage extends Context.Service<
  Storage,
  {
    /** Put a file of this host into the bucket. */
    readonly upload: (request: {
      readonly bucket: string;
      readonly key: string;
      readonly path: string;
      readonly contentType: string;
    }) => Effect.Effect<void, Trouble>;
    /** Fetch an object onto this host's disk, refused when larger than `maxBytes`. */
    readonly download: (request: {
      readonly bucket: string;
      readonly key: string;
      readonly path: string;
      readonly maxBytes: number;
    }) => Effect.Effect<StoredInfo, Trouble>;
    /** Whether the object is still there. */
    readonly exists: (bucket: string, key: string) => Effect.Effect<boolean>;
    /** Whether the bucket can be listed: the storage worker is there and has it. */
    readonly check: (
      bucket: string
    ) => Effect.Effect<{ readonly ready: boolean; readonly note: string }>;
  }
>()("media/Storage") {}

/** A failed call to the storage worker as a Trouble. */
const troubleOf =
  (what: string) =>
  (error: CallFailed): Trouble => {
    if (error.code === "function_not_found") {
      return new Trouble({
        message: `iii's storage worker is not on this engine; ${what} needs it (iii call compose::add worker=storage).`,
        reason: "unavailable",
      });
    }
    return new Trouble({
      message:
        `${what}: ${error.functionId} answered ${error.code}: ${error.message}`.slice(
          0,
          600
        ),
      reason: error.code === "TIMEOUT" ? "timeout" : "failed",
    });
  };

const SIGNED_SECONDS = 3600;

/** A failed call to the storage worker as a sweep's failure: which call, and iii's code. */
const failedCall = (failed: CallFailed): Failed => ({
  key: `${failed.functionId} ${failed.code}`,
  text: `${failed.functionId} answered ${failed.code}: ${failed.message}`,
});

export const storageLive = Layer.effect(
  Storage,
  Effect.gen(function* makeStorage() {
    const context = yield* Effect.context<IIIWorker>();
    const services =
      yield* Effect.context<Effect.Services<typeof settings.get>>();
    const ask = <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      Effect.provideContext(effect, context);

    const sign = (
      bucket: string,
      key: string,
      method: "GET" | "PUT",
      contentType?: string
    ) =>
      ask(
        call(presignUrl, {
          bucket,
          ...(contentType === undefined ? {} : { content_type: contentType }),
          expires_in_seconds: SIGNED_SECONDS,
          key,
          method,
        })
      ).pipe(
        Effect.map((signed) => signed.url),
        Effect.mapError(troubleOf("Keeping files"))
      );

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
        const url = yield* sign(bucket, key, "PUT", contentType);
        const { size } = yield* Effect.promise(async () => await stat(path));
        yield* Effect.tryPromise({
          catch: (error) =>
            new Trouble({
              message: `The file could not be put into storage: ${error instanceof Error ? error.message : String(error)}`,
              reason: "failed",
            }),
          try: async (signal) => {
            const answer = await fetch(url, {
              body: Readable.toWeb(createReadStream(path)) as ReadableStream,
              // A body that is a stream is sent as it is read.
              duplex: "half",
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
              ? new Trouble({
                  message: `There is no file ${key} in the bucket ${bucket}.`,
                  reason: "not_found",
                })
              : troubleOf("Reading a stored file")(failed)
          )
        );
        if (head.size > maxBytes) {
          return yield* new Trouble({
            message: `The file is ${Math.round(head.size / 1_048_576)} MB; files up to ${Math.round(maxBytes / 1_048_576)} MB are read (setting maxDownloadMb).`,
            reason: "too_large",
          });
        }
        const url = yield* sign(bucket, key, "GET");
        yield* Effect.tryPromise({
          catch: (error) =>
            new Trouble({
              message: `The stored file could not be fetched: ${error instanceof Error ? error.message : String(error)}`,
              reason: "failed",
            }),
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

    const check = (bucket: string) =>
      ask(call(listObjects, { bucket, limit: 1, prefix: DOWNLOADS })).pipe(
        Effect.as({
          note: `iii's storage worker, bucket ${bucket}`,
          ready: true,
        }),
        Effect.catchTag("CallFailed", (failed) =>
          Effect.succeed({
            note:
              failed.code === "function_not_found"
                ? "iii's storage worker is not on this engine: add it (iii call compose::add worker=storage)"
                : `the bucket ${bucket} could not be listed in iii's storage worker (setting bucket): ${failed.message}`,
            ready: false,
          })
        )
      );

    // Downloads past their time are deleted every hour. A failure is said once when it starts
    // or changes and once when it is over (repeating.ts); a delete that fails does not keep the
    // others from going.
    const report = yield* reporter("the hourly sweep of old downloads");
    const sweepOnce = Effect.gen(function* deleteOldDownloads() {
      const current = yield* Effect.provideContext(settings.get, services);
      const oldest = Date.now() - current.keepFileHours * 3_600_000;
      let cursor: string | undefined;
      let deleted = 0;
      let notDeleted = 0;
      let failure: Failed | null = null;
      do {
        const listed = yield* Effect.result(
          ask(
            call(listObjects, {
              bucket: current.bucket,
              limit: 500,
              prefix: DOWNLOADS,
              ...(cursor === undefined ? {} : { cursor }),
            })
          )
        );
        if (Result.isFailure(listed)) {
          failure = failedCall(listed.failure);
          break;
        }
        const page = listed.success;
        for (const object of page.objects) {
          if (Date.parse(object.last_modified) < oldest) {
            const gone = yield* Effect.result(
              ask(
                call(deleteObject, { bucket: current.bucket, key: object.key })
              )
            );
            if (Result.isSuccess(gone)) {
              deleted += 1;
            } else {
              notDeleted += 1;
              failure ??= failedCall(gone.failure);
            }
          }
        }
        cursor = page.next_cursor ?? undefined;
      } while (cursor !== undefined);
      if (deleted > 0) {
        yield* Effect.logInfo(`deleted ${deleted} downloads past their time`);
      }
      return failure === null || notDeleted === 0
        ? failure
        : {
            key: failure.key,
            text: `${notDeleted} downloads past their time not deleted; the first: ${failure.text}`,
          };
    });
    const sweep = sweepOnce.pipe(Effect.flatMap(report));
    yield* Effect.forkScoped(
      Effect.repeat(sweep, Schedule.spaced(Duration.hours(1)))
    );

    return { check, download, exists, upload };
  })
);
