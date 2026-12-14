/* oxlint-disable no-redeclare -- a schema and its type share one name, as Effect schemas do */
// Finished results, kept on the worker's own disk: one JSON file per job id under the data
// directory. A transcript takes minutes to make and megabytes are cheap, so nothing is done
// twice while it is still good. What has outlived `keepTextHours` is deleted, at start and
// every hour. Adapted from reader's store.ts.
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Result,
  Schedule,
  Schema,
} from "effect";

import { Host } from "./host.ts";
import { reporter } from "./repeating.ts";
import type { Failed } from "./repeating.ts";
import { settings } from "./settings.ts";

/** A result as it is kept: when it was made, and the answer as its contract encodes it. */
const KeptValue = Schema.Struct({
  savedAt: Schema.String,
  value: Schema.Unknown,
});
type KeptValue = typeof KeptValue.Type;

/**
 * Where an answer is kept, by what decides how long: text (details, captions, transcripts) by
 * `keepTextHours`, the answers of downloads by `keepFileHours`, as long as their files.
 */
export type Shelf = "text" | "files";

export class Store extends Context.Service<
  Store,
  {
    /** The kept answer for this id when it is younger than `hours`; decoded with `schema`. */
    readonly get: <A>(
      shelf: Shelf,
      id: string,
      schema: Schema.Codec<A, unknown>,
      hours: number
    ) => Effect.Effect<Option.Option<A>>;
    readonly put: <A>(
      shelf: Shelf,
      id: string,
      schema: Schema.Codec<A, unknown>,
      value: A
    ) => Effect.Effect<void>;
  }
>()("media/Store") {}

const text = Schema.fromJsonString(KeptValue);

const isGood = (savedAt: string, hours: number) =>
  Date.now() - Date.parse(savedAt) < hours * 3_600_000;

// A missing file, and one an older version wrote, both mean "not kept".
const load = (file: string) =>
  Effect.tryPromise(async () => await readFile(file, "utf-8")).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(text)),
    Effect.option
  );

/** What a failed file operation says: Node's code for why, such as ENOENT or EACCES. */
const SystemError = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
});
type SystemError = typeof SystemError.Type;

/** The reason a file operation rejected with, read at the boundary where it rejected. */
const systemError = (cause: unknown): SystemError =>
  Option.getOrElse(Schema.decodeUnknownOption(SystemError)(cause), () => ({
    code: "unknown",
    message: String(cause),
  }));

/** A failed file operation as a failure: what it did, and the system's code for why. */
const failedOn = (what: string, error: SystemError): Failed => ({
  key: `${what} ${error.code}`,
  text: `${what}: ${error.message}`,
});

export const storeLive = Layer.effect(
  Store,
  Effect.gen(function* makeStore() {
    const host = yield* Host;
    const folderOf = (shelf: Shelf) =>
      path.resolve(host.dataDir, "kept", shelf);
    const fileOf = (shelf: Shelf, id: string) =>
      path.join(folderOf(shelf), `${id}.json`);

    // Files on their way into or out of a container belong to a job; a job that a crash or a
    // kill ended left its folder behind, and no job runs yet.
    yield* Effect.promise(async () => {
      await rm(path.resolve(host.dataDir, "passing"), {
        force: true,
        recursive: true,
      });
    });

    // A file's age is read from the disk, so the sweep opens no file. A failure is said once
    // when it starts or changes and once when it is over (repeating.ts).
    const sweepShelf = (shelf: Shelf, hours: number) =>
      Effect.gen(function* deleteExpired() {
        const folder = folderOf(shelf);
        const listed = yield* Effect.result(
          Effect.tryPromise({
            catch: systemError,
            try: async () => await readdir(folder),
          })
        );
        if (Result.isFailure(listed)) {
          // A shelf nothing was kept on yet has no folder: there is nothing to sweep.
          const failed = failedOn(
            `reading kept ${shelf} results`,
            listed.failure
          );
          return failed.key.endsWith(" ENOENT") ? null : failed;
        }
        let deleted = 0;
        let notDeleted = 0;
        let failure: Failed | null = null;
        for (const name of listed.success.filter((each) =>
          each.endsWith(".json")
        )) {
          const file = path.join(folder, name);
          const written = yield* Effect.tryPromise(async () => {
            const info = await stat(file);
            return info.mtime.toISOString();
          }).pipe(Effect.option);
          if (Option.isSome(written) && !isGood(written.value, hours)) {
            const gone = yield* Effect.result(
              Effect.tryPromise({
                catch: systemError,
                try: async () => {
                  await unlink(file);
                },
              })
            );
            if (Result.isSuccess(gone)) {
              deleted += 1;
            } else {
              notDeleted += 1;
              failure ??= failedOn(
                `deleting kept ${shelf} results`,
                gone.failure
              );
            }
          }
        }
        if (deleted > 0) {
          yield* Effect.logInfo(
            `deleted ${deleted} kept ${shelf} results past their time`
          );
        }
        return failure === null
          ? null
          : {
              key: failure.key,
              text: `${notDeleted} past their time not deleted; the first: ${failure.text}`,
            };
      });
    const reports = {
      files: yield* reporter("the hourly sweep of kept download answers"),
      text: yield* reporter("the hourly sweep of kept texts"),
    };
    const sweep = Effect.gen(function* sweepShelves() {
      const current = yield* settings.get;
      yield* reports.text(yield* sweepShelf("text", current.keepTextHours));
      yield* reports.files(yield* sweepShelf("files", current.keepFileHours));
    });
    yield* Effect.forkScoped(
      Effect.repeat(sweep, Schedule.spaced(Duration.hours(1)))
    );

    return {
      get: (shelf, id, schema, hours) =>
        load(fileOf(shelf, id)).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.succeedNone,
              onSome: (kept: KeptValue) =>
                isGood(kept.savedAt, hours)
                  ? Schema.decodeUnknownEffect(schema)(kept.value).pipe(
                      Effect.option
                    )
                  : Effect.succeedNone,
            })
          )
        ),
      // Keeping is a courtesy to the next caller: a full disk must not fail the job itself.
      put: (shelf, id, schema, value) =>
        Schema.encodeEffect(schema)(value).pipe(
          Effect.flatMap((encoded) =>
            Schema.encodeEffect(text)({
              savedAt: new Date().toISOString(),
              value: encoded,
            })
          ),
          Effect.flatMap((json) =>
            Effect.tryPromise(async () => {
              await mkdir(folderOf(shelf), { recursive: true });
              const partial = `${fileOf(shelf, id)}.${process.pid}.part`;
              await writeFile(partial, json, "utf-8");
              await rename(partial, fileOf(shelf, id));
            })
          ),
          Effect.ignore({ log: "Warn", message: `could not keep result ${id}` })
        ),
    };
  })
);

/** A store that lives in memory, for tests. */
export const storeInMemory = (
  kept = new Map<string, { savedAt: string; value: unknown }>()
): Layer.Layer<Store> =>
  Layer.succeed(Store, {
    get: (shelf, id, schema, hours) =>
      Effect.suspend(() => {
        const found = kept.get(`${shelf}/${id}`);
        return found === undefined || !isGood(found.savedAt, hours)
          ? Effect.succeedNone
          : Schema.decodeUnknownEffect(schema)(found.value).pipe(Effect.option);
      }),
    put: (shelf, id, schema, value) =>
      Schema.encodeEffect(schema)(value).pipe(
        Effect.flatMap((encoded) =>
          Effect.sync(() => {
            kept.set(`${shelf}/${id}`, {
              savedAt: new Date().toISOString(),
              value: encoded,
            });
          })
        ),
        Effect.ignore
      ),
  });
