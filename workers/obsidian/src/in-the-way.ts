// What keeps the folder from following a change. Git overwrites an ignored file without a word, and
// deletes whatever is in a folder a file takes the place of. So before main moves, `nothingInTheWay` refuses
// a change that would touch anything the history does not hold: what an ignore rule keeps out, hidden
// files, symlinks, another repository, a file that cannot be read.
import type { Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import { BadPath } from "./contract/failures.ts";
import { gitFields, gitText } from "./git.ts";
import { same } from "./links.ts";
import { blobAt, MAIN } from "./repository.ts";
import { belowUnreadRules, ignoredOf } from "./rules.ts";

/** What is at a path; `unknown` when the file system does not let the worker tell. */
type Found =
  | { readonly is: "nothing" }
  | { readonly is: "unknown" }
  | { readonly is: "there"; readonly stats: Stats };

/** What is at a path of the folder, itself and not what it links to. */
export const at = (dir: string, path: string) =>
  Effect.promise(async (): Promise<Found> => {
    try {
      const stats = await lstat(nodePath.join(dir, path));
      return { is: "there", stats };
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? error.code : undefined;
      return code === "ENOENT" || code === "ENOTDIR"
        ? { is: "nothing" }
        : { is: "unknown" };
    }
  });

const IGNORED =
  "an ignore rule keeps it out of the vault, so what a write replaced there could not be brought back; taking the rule away brings it in";
const UNTRACKED =
  "something the vault does not keep is there, and it could not be brought back";
const GONE =
  "it is gone from the folder though the vault still has it: a file of ignore rules cannot be read, so nothing leaves the vault, or its tracking was switched off by hand";
const UNREAD =
  "the file there cannot be read, so the vault does not have its text";

const refuse = (path: string, reason: string) =>
  Effect.fail(new BadPath({ path, reason }));

/** Fails unless a file can be written below the folders of `path`. */
const foldersLetIt = (dir: string, path: string, leaves: ReadonlySet<string>) =>
  Effect.gen(function* foldersLetItEffect() {
    const parts = path.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      const parent = parts.slice(0, depth).join("/");
      const found = yield* at(dir, parent);
      if (found.is === "nothing") {
        return;
      }
      if (found.is === "unknown") {
        return yield* refuse(path, UNREAD);
      }
      if (found.stats.isSymbolicLink()) {
        return yield* refuse(path, "it is inside a symlinked folder");
      }
      if (!found.stats.isDirectory()) {
        // A note that makes way for a folder of its name.
        if (leaves.has(parent)) {
          return;
        }
        return yield* refuse(path, UNTRACKED);
      }
      const repository = yield* at(dir, `${parent}/.git`);
      if (repository.is !== "nothing") {
        return yield* refuse(path, "it is inside another Git repository");
      }
    }
  });

/** Whether a folder holds only the files in `leaves`, so a file can take its place. */
const holdsOnly = (
  dir: string,
  folder: string,
  leaves: ReadonlySet<string>
): Effect.Effect<boolean> =>
  Effect.promise(async () => {
    try {
      return await readdir(nodePath.join(dir, folder), { withFileTypes: true });
    } catch {
      return [];
    }
  }).pipe(
    // An empty folder, or one that cannot be read, is not one the vault knows.
    Effect.flatMap((entries) =>
      Effect.gen(function* everyEntry() {
        for (const entry of entries) {
          const path = `${folder}/${entry.name}`;
          const known = entry.isDirectory()
            ? yield* holdsOnly(dir, path, leaves)
            : leaves.has(path) || leaves.has(path.normalize("NFC"));
          if (!known) {
            return false;
          }
        }
        return entries.length > 0;
      })
    )
  );

/** Fails unless a file can be added at `path`, where its folders let it. */
const placeIsFree = (dir: string, path: string, leaves: ReadonlySet<string>) =>
  Effect.gen(function* placeIsFreeEffect() {
    const found = yield* at(dir, path);
    if (found.is === "nothing") {
      return;
    }
    if (found.is === "unknown") {
      return yield* refuse(path, UNREAD);
    }
    if (found.stats.isDirectory()) {
      if (yield* holdsOnly(dir, path, leaves)) {
        return;
      }
      return yield* refuse(path, UNTRACKED);
    }
    // The same file under another spelling, on a disk that takes both for one.
    for (const old of leaves) {
      if (same(old) === same(path)) {
        const other = yield* at(dir, old);
        if (other.is === "there" && other.stats.ino === found.stats.ino) {
          return;
        }
      }
    }
    return yield* refuse(path, UNTRACKED);
  });

/** What a rule may not keep out: a note's own text, or, when a conflict is settled, any text. */
export type Returning = "its own text" | "any text";

/**
 * Whether a write brings back a note the vault had: the path was in main itself, not only on a side
 * of a conflict that was turned down (`--first-parent`), and the text is in the history, wherever it
 * stood. A rule keeps new files out, never this, or a deletion could not be undone.
 */
const comesBack = (
  dir: string,
  path: string,
  to: string,
  returning: Returning
) =>
  Effect.gen(function* comesBackEffect() {
    const history = ["log", "-1", "--format=%H", "--full-history", "-m"];
    const held = [...history, "--first-parent", MAIN, "--", path];
    if ((yield* gitText(dir, held)) === "") {
      return false;
    }
    if (returning === "any text") {
      return true;
    }
    const blob = yield* blobAt(dir, to, path);
    return (
      blob !== undefined &&
      (yield* gitText(dir, [...history, `--find-object=${blob}`, MAIN])) !== ""
    );
  });

/**
 * Fails with BadPath, naming the first path in the way, when bringing the folder from `from`, which
 * it holds, to `to` (a commit or a tree) would destroy something the history does not hold, or stop
 * halfway. A note that is gone from the folder though the vault has it is in the way too, unless
 * `followed`: main has the change then, and the folder only comes after.
 */
export const nothingInTheWay = (
  dir: string,
  from: string,
  to: string,
  returning: Returning = "its own text",
  followed = false
) =>
  Effect.gen(function* nothingInTheWayEffect() {
    const changed = yield* gitFields(dir, [
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--name-status",
      from,
      to,
    ]);
    const added: string[] = [];
    const held: string[] = [];
    const leaves = new Set<string>();
    for (let index = 0; index + 1 < changed.length; index += 2) {
      const path = changed[index + 1] ?? "";
      (changed[index] === "A" ? added : held).push(path);
      if (changed[index] === "D") {
        leaves.add(path);
      }
    }
    // Everything readable was staged: what still differs from the index could not be read.
    const unread = new Set(
      held.length === 0
        ? []
        : yield* gitFields(dir, ["diff-files", "-z", "--name-only"])
    );
    for (const path of held) {
      const found = yield* at(dir, path);
      if (found.is === "nothing") {
        if (followed) {
          // The folders it goes into may be something else by now, such as a symlink.
          if (!leaves.has(path)) {
            yield* foldersLetIt(dir, path, leaves);
          }
          continue;
        }
        return yield* refuse(path, GONE);
      }
      if (unread.has(path) || found.is === "unknown") {
        return yield* refuse(path, UNREAD);
      }
    }
    for (const path of added) {
      yield* foldersLetIt(dir, path, leaves);
    }
    const ignored = yield* ignoredOf(dir, added);
    for (const path of added) {
      if (ignored.has(path)) {
        const there = yield* at(dir, path);
        if (
          there.is !== "nothing" ||
          !(yield* comesBack(dir, path, to, returning))
        ) {
          return yield* refuse(path, IGNORED);
        }
      }
      yield* placeIsFree(dir, path, leaves);
    }
  });

/**
 * Fails with BadPath when `to` has a path `from` does not, where the ignore rules cannot be read:
 * it might be one the person keeps out, and once in the history it goes to every device. A note the
 * vault had may come back all the same.
 */
export const rulesAreKnown = (
  dir: string,
  from: string,
  to: string,
  returning: Returning = "its own text"
) =>
  Effect.gen(function* rulesAreKnownEffect() {
    const added = yield* gitFields(dir, [
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--diff-filter=A",
      "--name-only",
      from,
      to,
    ]);
    for (const [path, rules] of yield* belowUnreadRules(dir, added)) {
      if (yield* comesBack(dir, path, to, returning)) {
        continue;
      }
      return yield* refuse(
        path,
        `the rules in ${JSON.stringify(rules)} cannot be read (Git follows no .gitignore that is a symlink), so nobody can tell whether they keep it out of the vault; nothing new comes in there until the worker can read that file`
      );
    }
  });
