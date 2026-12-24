// The rules that keep files out of the vault: which paths an ignore rule names, and which rules Git
// cannot use. Git goes on without a rule file it cannot read, so what that file names would come
// into the vault, from where every device pulls it: nothing new comes in below such a file.
import { constants } from "node:fs";
import { access, lstat, stat } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import { gitFields, gitText } from "./git.ts";

const NONE: ReadonlySet<string> = new Set();

/**
 * Those of the paths an ignore rule keeps out of the vault, whatever its source: a .gitignore in
 * any folder, .git/info/exclude or an excludes file. A file tracked already is not one of them.
 * The paths may not exist; none may lead through a symlink.
 */
export const ignoredOf = (dir: string, paths: readonly string[]) =>
  paths.length === 0
    ? Effect.succeed(NONE)
    : gitFields(dir, ["check-ignore", "-z", "--stdin"], {
        accept: [1],
        // It takes no literal pathspecs; after `./` nothing in a name is read as one.
        env: { GIT_LITERAL_PATHSPECS: "0" },
        input: paths.map((path) => `./${path}\0`).join(""),
      }).pipe(
        Effect.map(
          (found): ReadonlySet<string> =>
            new Set(found.map((path) => path.slice(2)))
        )
      );

/** The folders a path is in, the vault's own ("") first. */
const foldersOf = (path: string) => {
  const parts = path.split("/").slice(0, -1);
  return ["", ...parts.map((_, depth) => parts.slice(0, depth + 1).join("/"))];
};

/** Whether Git reads this file of rules, or there is none. Only a .gitignore may be no symlink. */
const isUsable = async (file: string, links: "followed" | "refused") => {
  try {
    const found = await (links === "followed" ? stat(file) : lstat(file));
    if (!found.isFile()) {
      return false;
    }
    await access(file, constants.R_OK);
    return true;
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? error.code : undefined;
    return code === "ENOENT" || code === "ENOTDIR";
  }
};

/** The files of rules for the whole vault: its own, and the excludes file Git is told of. */
const rulesForAll = (dir: string) =>
  gitText(dir, ["config", "--type=path", "--get", "core.excludesFile"], {
    accept: [1],
  }).pipe(
    Effect.map((set) => {
      const home =
        process.env.XDG_CONFIG_HOME ??
        nodePath.join(process.env.HOME ?? "", ".config");
      return [
        ".git/info/exclude",
        set === "" ? nodePath.join(home, "git", "ignore") : set,
      ];
    })
  );

/**
 * The paths whose rules cannot be read, each with the file that has them: a .gitignore above it
 * that the worker may not read or that is a symlink, or a file of rules for the whole vault. Nobody
 * can tell whether a rule in it names them.
 */
export const belowUnreadRules = (dir: string, paths: readonly string[]) =>
  Effect.gen(function* belowUnreadRulesEffect() {
    const below = new Map<string, string>();
    if (paths.length === 0) {
      return below;
    }
    const forAll = yield* rulesForAll(dir);
    const unread = yield* Effect.promise(async () => {
      const found = new Map<string, string>();
      await Promise.all([
        ...[...new Set(paths.flatMap(foldersOf))].map(async (folder) => {
          const file = nodePath.posix.join(folder, ".gitignore");
          if (!(await isUsable(nodePath.join(dir, file), "refused"))) {
            found.set(folder, file);
          }
        }),
        ...forAll.map(async (file) => {
          if (!(await isUsable(nodePath.resolve(dir, file), "followed"))) {
            found.set("", file);
          }
        }),
      ]);
      return found;
    });
    for (const path of unread.size === 0 ? [] : paths) {
      const folder = foldersOf(path).find((each) => unread.has(each));
      if (folder !== undefined) {
        below.set(path, unread.get(folder) ?? "");
      }
    }
    return below;
  });

/**
 * Those of the paths that are not in the vault because of a rule: one names them, or they are not
 * in it yet and the rules above them cannot be read.
 */
export const keptOut = (dir: string, paths: readonly string[]) =>
  Effect.gen(function* keptOutEffect() {
    const ignored = yield* ignoredOf(dir, paths);
    const below = yield* belowUnreadRules(dir, paths);
    if (below.size === 0) {
      return ignored;
    }
    const tracked = new Set(yield* gitFields(dir, ["ls-files", "-z"]));
    return new Set([
      ...ignored,
      ...[...below.keys()].filter(
        // A Mac's folder may list a name decomposed that Git holds composed.
        (path) => !tracked.has(path) && !tracked.has(path.normalize("NFC"))
      ),
    ]);
  });
