// Files go through iii's storage worker, never through a function's answer: a download is put
// into a bucket with a signed PUT, and a stored file to be put into words is fetched with a
// signed GET. The bytes stream between this host's disk and the storage worker's listener;
// only the signed address crosses the engine. Downloads live under `downloads/` in the
// bucket, and only those are swept away after `keepFileHours`.
import { makeTransfers } from "container-job/podman";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Result,
  Schedule,
  Schema,
} from "effect";
import { call, defineFunction, sayOnChange } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { settings } from "./settings.ts";
import { Trouble } from "./trouble.ts";

/** Where media::download puts files, inside the bucket. The sweep touches nothing else. */
export const DOWNLOADS = "downloads/";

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

/**
 * A failed call to the storage worker as a sweep's failure: which call, and iii's code. Its
 * message is left out: it can name the object, and a failure must read the same while it lasts
 * for `sayOnChange` to say it once.
 */
const failedCall = (failed: CallFailed): string =>
  `${failed.functionId} answered ${failed.code}`;

export const storageLive = Layer.effect(
  Storage,
  Effect.gen(function* makeStorage() {
    const context = yield* Effect.context<IIIWorker>();
    const services =
      yield* Effect.context<Effect.Services<typeof settings.get>>();
    const ask = <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      Effect.provideContext(effect, context);

    const { upload, download, exists } = yield* makeTransfers({
      call: troubleOf,
      failed: (message) => new Trouble({ message, reason: "failed" }),
      missing: (bucket, key) =>
        new Trouble({
          message: `There is no file ${key} in the bucket ${bucket}.`,
          reason: "not_found",
        }),
      tooLarge: (size, maxBytes) =>
        new Trouble({
          message: `The file is ${Math.round(size / 1_048_576)} MB; files up to ${Math.round(maxBytes / 1_048_576)} MB are read (setting maxDownloadMb).`,
          reason: "too_large",
        }),
    });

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
    // or changes and once when it is over (sayOnChange); a delete that fails does not keep the
    // others from going.
    const sweepOnce = Effect.gen(function* deleteOldDownloads() {
      const current = yield* Effect.provideContext(settings.get, services);
      const oldest = Date.now() - current.keepFileHours * 3_600_000;
      let cursor: string | undefined;
      let deleted = 0;
      let failure: string | undefined;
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
              failure ??= `downloads past their time are left: ${failedCall(gone.failure)}`;
            }
          }
        }
        cursor = page.next_cursor ?? undefined;
      } while (cursor !== undefined);
      if (deleted > 0) {
        yield* Effect.logInfo(`deleted ${deleted} downloads past their time`);
      }
      return failure;
    });
    const sweep = sweepOnce.pipe(
      Effect.flatMap((failure) =>
        sayOnChange("the hourly sweep of old downloads", failure)
      )
    );
    yield* Effect.forkScoped(
      Effect.repeat(sweep, Schedule.spaced(Duration.hours(1)))
    );

    return { check, download, exists, upload };
  })
);
