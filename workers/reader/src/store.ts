// Finished reads, kept on the reader's own disk: one JSON file per read under the data
// directory. A transcript takes minutes to make and megabytes are cheap, so nothing is read twice
// while it is still good. What has outlived its keep time is deleted, at start and every hour, and
// past the size the keepMostMb setting allows the oldest reads go first, whenever one is kept.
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

/** A kept read's file as the store knows it: its age, and its size on disk. */
interface Filed {
  readonly aged: Aged;
  readonly bytes: number;
}

/**
 * The files to delete so that what is left takes at most `most` bytes: the oldest reads first.
 */
export const overSize = (
  files: ReadonlyMap<string, Filed>,
  most: number
): readonly string[] => {
  let total = 0;
  for (const file of files.values()) {
    total += file.bytes;
  }
  const oldestFirst = [...files.entries()].toSorted(
    ([, one], [, other]) =>
      Date.parse(one.aged.readAt) - Date.parse(other.aged.readAt)
  );
  const going: string[] = [];
  for (const [name, file] of oldestFirst) {
    if (total <= most) {
      break;
    }
    going.push(name);
    total -= file.bytes;
  }
  return going;
};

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
>()("reader/Store") {}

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
    // The settings, for a keep that holds the store to its size.
    const withSettings =
      yield* Effect.context<Effect.Services<typeof settings.get>>();
    const folder = path.resolve(host.dataDir, "reads");
    const fileOf = (id: string) => path.join(folder, `${id}.json`);

    // What the sweep needs to know of each file, so that it opens a file only once: when it was
    // read, what kind it is and its size, or null for a file that is not a kept read.
    const seen = new Map<string, Filed | null>();

    const remove = (name: string) =>
      Effect.tryPromise(async () => {
        await unlink(path.join(folder, name));
      }).pipe(
        Effect.ignore,
        Effect.tap(() => Effect.sync(() => seen.delete(name)))
      );

    // Past the size the setting allows, the oldest reads go first.
    const holdToSize = Effect.gen(function* deleteOldest() {
      const current = yield* settings.get;
      const known = new Map<string, Filed>();
      for (const [name, file] of seen) {
        if (file !== null) {
          known.set(name, file);
        }
      }
      const going = overSize(known, current.keepMostMb * 1024 * 1024);
      for (const name of going) {
        yield* remove(name);
      }
      if (going.length > 0) {
        yield* Effect.logInfo(
          `deleted ${going.length} kept reads, the oldest, past keepMostMb`
        );
      }
    });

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
          const size = yield* Effect.tryPromise(async () => {
            const info = await stat(file);
            return info.size;
          }).pipe(Effect.orElseSucceed(() => 0));
          seen.set(
            name,
            kept === undefined ? null : { aged: agedOf(kept), bytes: size }
          );
        }
        const filed = seen.get(name) ?? null;
        // A file that does not read as a kept read goes too: nothing will ever serve it.
        if (filed === null || !isGood(filed.aged, current)) {
          yield* remove(name);
          deleted += 1;
        }
      }
      if (deleted > 0) {
        yield* Effect.logInfo(`deleted ${deleted} kept reads past their time`);
      }
      yield* holdToSize;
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
              seen.set(`${id}.json`, {
                aged: agedOf(kept),
                bytes: Buffer.byteLength(json),
              });
            })
          ),
          Effect.andThen(Effect.provideContext(holdToSize, withSettings)),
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
