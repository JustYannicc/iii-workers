// What changes in the folder past the worker (an agent's shell, an editor, a script) becomes a
// version within seconds, not only at the next write: two such changes in a row would else leave the
// first one nowhere. The folder is looked at, file by file, since that sees every change on every
// disk; Git is asked only when something is different from the last look.
import type { BigIntStats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import nodePath from "node:path";

import { Duration, Effect, Layer, Option } from "effect";
import { saidOnce } from "iii-effect";

import { current, vaultIo } from "./context.ts";
import { announce } from "./devices.ts";
import { absorbFolder } from "./folder.ts";
import { exclusively, headOf } from "./repository.ts";
import { settings } from "./settings.ts";

/** The shortest time between two looks. */
const PAUSE = 1000;
/** The time after a look that failed: what is in the way does not go within a second. */
const FIRST_PAUSE_AFTER_FAILURE = 30_000;
const LONGEST_PAUSE = 900_000;
/** A look takes at most one part in this many of the worker's time, however many files there are. */
const SHARE = 20;

const lineOf = (path: string, stats: BigIntStats) =>
  `${path}\0${stats.ino}\0${stats.size}\0${stats.ctimeNs}`;

/** What is in a folder, or nothing where it went away meanwhile. */
const entriesOf = async (dir: string) => {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** What tells a file from another state of it: none where it went away meanwhile. */
const stateOf = async (path: string) => {
  try {
    return [lineOf(path, await lstat(path, { bigint: true }))];
  } catch {
    return [];
  }
};

/** Every file below `dir` with what changes when it does; nothing hidden, and no link is followed. */
const linesOf = async (dir: string): Promise<readonly string[]> => {
  const entries = await entriesOf(dir);
  const found = await Promise.all(
    entries.map(async (entry) => {
      const path = nodePath.join(dir, entry.name);
      if (entry.name.startsWith(".") && entry.name !== ".gitignore") {
        return [];
      }
      return entry.isDirectory() ? await linesOf(path) : await stateOf(path);
    })
  );
  return found.flat();
};

/** What the folder looked like when it was last taken in, by folder. */
const seen = new Map<string, string>();

/** Takes in what is different from the last look, and says how long to wait for the next. */
export const lookAtFolder = Effect.gen(function* lookAtFolderEffect() {
  const { folder: root } = yield* settings.get;
  if (root === "") {
    return PAUSE;
  }
  const { dir } = yield* current;
  const start = Date.now();
  const lines = yield* Effect.promise(async () => await linesOf(dir));
  const took = Date.now() - start;
  const looks = lines.toSorted().join("\n");
  if (seen.get(dir) !== looks) {
    const { now, was } = yield* vaultIo(
      exclusively(
        Effect.gen(function* takeIn() {
          const before = yield* headOf(dir);
          const after = yield* absorbFolder(dir);
          return { now: after, was: before };
        })
      )
    );
    // Opening the folder has taken in what changed while no worker ran, so the first look finds
    // nothing new: whoever follows the vault is told where it is all the same.
    const isFirst = !seen.has(dir);
    // What the worker writes itself looks different too: the next look finds nothing to take in.
    seen.set(dir, looks);
    if (isFirst || was !== now) {
      yield* announce(dir, now);
    }
  }
  return Math.max(PAUSE, took * SHARE);
});

/** Longer after each look in a row that failed: 30 seconds, a minute, two, up to a quarter hour. */
const pauseAfter = (failed: number) =>
  Math.min(FIRST_PAUSE_AFTER_FAILURE * 2 ** (failed - 1), LONGEST_PAUSE);

const keepLooking = Effect.gen(function* keepLookingEffect() {
  let failed = 0;
  while (true) {
    const pause = yield* lookAtFolder.pipe(saidOnce("look at the folder"));
    failed = Option.isNone(pause) ? failed + 1 : 0;
    const wait = Option.isNone(pause) ? pauseAfter(failed) : pause.value;
    yield* Effect.sleep(Duration.millis(wait));
  }
});

/** Looks at the folder for as long as the worker runs. */
export const folderLayer = Layer.effectDiscard(
  keepLooking.pipe(Effect.forkScoped)
);
