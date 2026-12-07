/* oxlint-disable no-redeclare -- a schema and its type share one name, as Effect schemas do */
// Finished results, kept on the worker's own disk: one JSON file per job id under the data
// directory. A transcript takes minutes to make and megabytes are cheap, so nothing is done
// twice while it is still good. What has outlived `keepTextHours` is deleted, at start and
// every hour. Adapted from signalbox-reader's store.ts.
import {
  mkdir,
  readdir,
  readFile,
  rename,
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
  Schedule,
  Schema,
} from "effect";

import { Host } from "./host.ts";
import { settings } from "./settings.ts";

/** A result as it is kept: when it was made, and the answer as its contract encodes it. */
const KeptValue = Schema.Struct({
  savedAt: Schema.String,
  value: Schema.Unknown,
});
type KeptValue = typeof KeptValue.Type;

export class Store extends Context.Service<
  Store,
  {
    /** The kept answer for this id when it is younger than `hours`; decoded with `schema`. */
    readonly get: <A>(
      id: string,
      schema: Schema.Codec<A, unknown>,
      hours: number
    ) => Effect.Effect<Option.Option<A>>;
    readonly put: <A>(
      id: string,
      schema: Schema.Codec<A, unknown>,
      value: A
    ) => Effect.Effect<void>;
  }
>()("signalbox-media/Store") {}

const text = Schema.fromJsonString(KeptValue);

const isGood = (savedAt: string, hours: number) =>
  Date.now() - Date.parse(savedAt) < hours * 3_600_000;

// A missing file, and one an older version wrote, both mean "not kept".
const load = (file: string) =>
  Effect.tryPromise(async () => await readFile(file, "utf-8")).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(text)),
    Effect.option
  );

export const storeLive = Layer.effect(
  Store,
  Effect.gen(function* makeStore() {
    const host = yield* Host;
    const folder = path.resolve(host.dataDir, "kept");
    const fileOf = (id: string) => path.join(folder, `${id}.json`);

    // A file's age is read from the disk, so the sweep opens no file.
    const sweep = Effect.gen(function* deleteExpired() {
      const current = yield* settings.get;
      const names = yield* Effect.tryPromise(
        async () => await readdir(folder)
      ).pipe(Effect.orElseSucceed((): string[] => []));
      let deleted = 0;
      for (const name of names.filter((each) => each.endsWith(".json"))) {
        const file = path.join(folder, name);
        const written = yield* Effect.tryPromise(async () => {
          const info = await stat(file);
          return info.mtime.toISOString();
        }).pipe(Effect.option);
        if (
          Option.isSome(written) &&
          !isGood(written.value, current.keepTextHours)
        ) {
          yield* Effect.tryPromise(async () => {
            await unlink(file);
          }).pipe(Effect.ignore);
          deleted += 1;
        }
      }
      if (deleted > 0) {
        yield* Effect.logInfo(
          `deleted ${deleted} kept results past their time`
        );
      }
    });
    yield* Effect.forkScoped(
      Effect.repeat(sweep, Schedule.spaced(Duration.hours(1)))
    );

    return {
      get: (id, schema, hours) =>
        load(fileOf(id)).pipe(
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
      put: (id, schema, value) =>
        Schema.encodeEffect(schema)(value).pipe(
          Effect.flatMap((encoded) =>
            Schema.encodeEffect(text)({
              savedAt: new Date().toISOString(),
              value: encoded,
            })
          ),
          Effect.flatMap((json) =>
            Effect.tryPromise(async () => {
              await mkdir(folder, { recursive: true });
              const partial = `${fileOf(id)}.${process.pid}.part`;
              await writeFile(partial, json, "utf-8");
              await rename(partial, fileOf(id));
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
    get: (id, schema, hours) =>
      Effect.suspend(() => {
        const found = kept.get(id);
        return found === undefined || !isGood(found.savedAt, hours)
          ? Effect.succeedNone
          : Schema.decodeUnknownEffect(schema)(found.value).pipe(Effect.option);
      }),
    put: (id, schema, value) =>
      Schema.encodeEffect(schema)(value).pipe(
        Effect.flatMap((encoded) =>
          Effect.sync(() => {
            kept.set(id, { savedAt: new Date().toISOString(), value: encoded });
          })
        ),
        Effect.ignore
      ),
  });
