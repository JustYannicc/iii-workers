// Finished reads, kept on the reader's own disk: one JSON file per read under the data
// directory. A transcript takes minutes to make and megabytes are cheap, so nothing is read twice
// while it is still good. What has outlived its keep time is deleted, at start and every hour.
import {
  mkdir,
  readdir,
  readFile,
  rename,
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

import type { Kind } from "./contracts.ts";
import { Host } from "./host.ts";
import { Kept } from "./reading.ts";
import { settings } from "./settings.ts";
import type { ReaderSettings } from "./settings.ts";

/** How long a read of this kind is kept, by the settings. */
export const keepHours = (kind: Kind, current: ReaderSettings): number => {
  if (kind === "video" || kind === "audio") {
    return current.keepMediaHours;
  }
  return kind === "post" ? current.keepPostHours : current.keepPageHours;
};

/** What decides whether a kept read is still good: when it was read, and what kind it is. */
interface Aged {
  readonly readAt: string;
  readonly kind: Kind;
}

const agedOf = (kept: Kept): Aged => ({
  kind: kept.reading.kind,
  readAt: kept.readAt,
});

const isGood = (aged: Aged, current: ReaderSettings): boolean =>
  Date.now() - Date.parse(aged.readAt) <
  keepHours(aged.kind, current) * 3_600_000;

export const stillGood = (kept: Kept, current: ReaderSettings): boolean =>
  isGood(agedOf(kept), current);

export class Store extends Context.Service<
  Store,
  {
    readonly get: (id: string) => Effect.Effect<Option.Option<Kept>>;
    readonly put: (id: string, kept: Kept) => Effect.Effect<void>;
  }
>()("signalbox-reader/Store") {}

const text = Schema.fromJsonString(Schema.toCodecJson(Kept));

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
    const folder = path.resolve(host.dataDir, "reads");
    const fileOf = (id: string) => path.join(folder, `${id}.json`);

    // What the hourly sweep needs to know of each file, so that it opens a file only once:
    // when it was read and what kind it is, or null for a file that is not a kept read.
    const seen = new Map<string, Aged | null>();

    const sweep = Effect.gen(function* deleteExpired() {
      const current = yield* settings.get;
      const names = yield* Effect.tryPromise(
        async () => await readdir(folder)
      ).pipe(Effect.orElseSucceed((): string[] => []));
      let deleted = 0;
      for (const name of names.filter((each) => each.endsWith(".json"))) {
        const file = path.join(folder, name);
        if (!seen.has(name)) {
          const kept = Option.getOrUndefined(yield* load(file));
          seen.set(name, kept === undefined ? null : agedOf(kept));
        }
        const aged = seen.get(name) ?? null;
        // A file that does not read as a kept read goes too: nothing will ever serve it.
        if (aged === null || !isGood(aged, current)) {
          yield* Effect.tryPromise(async () => {
            await unlink(file);
          }).pipe(Effect.ignore);
          seen.delete(name);
          deleted += 1;
        }
      }
      if (deleted > 0) {
        yield* Effect.logInfo(`deleted ${deleted} kept reads past their time`);
      }
    });
    yield* Effect.forkScoped(
      Effect.repeat(sweep, Schedule.spaced(Duration.hours(1)))
    );

    return {
      get: (id) => load(fileOf(id)),
      // Keeping is a courtesy to the next caller: a full disk must not fail the read itself.
      put: (id, kept) =>
        Schema.encodeEffect(text)(kept).pipe(
          Effect.flatMap((json) =>
            Effect.tryPromise(async () => {
              await mkdir(folder, { recursive: true });
              const partial = `${fileOf(id)}.${process.pid}.part`;
              await writeFile(partial, json, "utf-8");
              await rename(partial, fileOf(id));
              seen.set(`${id}.json`, agedOf(kept));
            })
          ),
          Effect.ignore({ log: "Warn", message: `could not keep read ${id}` })
        ),
    };
  })
);

/** A store that lives in memory, for tests. Every lookup takes a turn, as one on a disk does. */
export const storeInMemory = (
  kept = new Map<string, Kept>()
): Layer.Layer<Store> =>
  Layer.succeed(Store, {
    get: (id) =>
      Effect.yieldNow.pipe(
        Effect.map(() => Option.fromNullishOr(kept.get(id)))
      ),
    put: (id, value) =>
      Effect.sync(() => {
        kept.set(id, value);
      }),
  });
