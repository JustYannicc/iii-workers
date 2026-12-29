// What of the folder is in the vault: every regular file as it is on disk, but for hidden files and
// what an ignore rule keeps out. The history holds the files' own bytes, whatever Git's attributes
// say (KEPT_AS_THEY_ARE).
import nodePath from "node:path";

import { Effect } from "effect";

import { git, gitNames, gitText } from "./git.ts";
import { at } from "./in-the-way.ts";
import { FOLDER, MAIN } from "./repository.ts";
import { belowUnreadRules } from "./rules.ts";
import { warnOnce } from "./warned.ts";
import { ownText, replaceFile } from "./whole-file.ts";

/** `git add --ignore-errors` answers 1 when it left out files it could not read. */
const UNREADABLE = [1] as const;
/** What git answers about a ref that is not there yet: a vault that was just made. */
const NO_COMMIT = [128] as const;

/** Every file whose tracking was switched off by hand, as `<letter> <path>`. */
const switchedOff = (dir: string) =>
  gitNames(dir, ["ls-files", "-v", "-z"]).pipe(
    Effect.map(({ read }) => read.filter((entry) => /^[a-zS] /u.test(entry)))
  );

const mark = (dir: string, flag: string, paths: readonly string[]) =>
  paths.length === 0
    ? Effect.void
    : git(dir, ["update-index", flag, "-z", "--stdin"], {
        input: paths.map((path) => `${path}\0`).join(""),
      });

/**
 * Tracks again each file whose tracking was switched off by hand (assume-unchanged,
 * skip-worktree) and that is there: a change to it would go unseen.
 */
const seeEveryFile = (dir: string) =>
  Effect.gen(function* seeEveryFileEffect() {
    const there: string[] = [];
    for (const entry of yield* switchedOff(dir)) {
      const path = entry.slice(2);
      const found = yield* at(dir, path);
      if (found.is !== "nothing") {
        there.push(path);
      }
    }
    yield* mark(dir, "--no-assume-unchanged", there);
    yield* mark(dir, "--no-skip-worktree", there);
  });

/**
 * Makes git read every file again: an index read from its own tree knows no file's size and time.
 * What is gone from the folder on purpose, its tracking switched off, stays so.
 */
const forgetTheFiles = (dir: string) =>
  Effect.gen(function* forgetTheFilesEffect() {
    yield* seeEveryFile(dir);
    const off = yield* switchedOff(dir);
    yield* git(dir, ["read-tree", yield* gitText(dir, ["write-tree"])]);
    yield* mark(
      dir,
      "--skip-worktree",
      off.map((entry) => entry.slice(2))
    );
  });

/**
 * The files the vault does not have yet: none an ignore rule names, none hidden, even where a rule
 * takes one in again (`!.env`). Another repository inside the folder is listed as `Name/`, not its
 * files, and is left alone. A file whose name is not UTF-8 stays out, and is named in the log.
 */
const listNew = (dir: string) =>
  Effect.gen(function* listNewEffect() {
    const { read, unreadable } = yield* gitNames(dir, [
      "ls-files",
      "-z",
      "--others",
      "--exclude-standard",
      "--exclude=.*",
    ]);
    for (const name of unreadable) {
      yield* warnOnce(
        dir,
        `${JSON.stringify(name)} stays out of the vault, since its name is not UTF-8 and no device could hold it; rename it to bring it in`
      );
    }
    return read.filter((path) => !path.endsWith("/"));
  });

/** Names each file of rules that holds the vault back: it does so until somebody puts it right. */
const warnOfRules = (dir: string, unread: ReadonlyMap<string, string>) =>
  Effect.forEach(
    new Set(unread.values()),
    (rules) =>
      warnOnce(
        dir,
        `the rules in ${JSON.stringify(rules)} cannot be read (Git follows no .gitignore that is a symlink): no new file comes into the vault below it, and no note leaves the vault by hand, until the worker can read it`
      ),
    { discard: true }
  );

/** Stages them. Below a .gitignore that cannot be used nothing new comes in. */
const stageNew = (dir: string) =>
  Effect.gen(function* stageNewEffect() {
    const found = yield* listNew(dir);
    const unknown = yield* belowUnreadRules(dir, found);
    yield* warnOfRules(dir, unknown);
    const files = found.filter((path) => !unknown.has(path));
    if (files.length > 0) {
      yield* git(
        dir,
        [
          "add",
          "--ignore-errors",
          "--pathspec-from-file=-",
          "--pathspec-file-nul",
        ],
        { accept: UNREADABLE, input: files.map((path) => `${path}\0`).join("") }
      );
    }
  }).pipe(
    // A file gone since it was listed stops git: list them again.
    Effect.retry({ times: 2 })
  );

/**
 * What is staged: each path with its mode, blob and stage, as `git ls-files -s` says them. Without
 * those whose name is not UTF-8, which an earlier version may have taken in: git alone has them.
 */
const staged = (dir: string) =>
  gitNames(dir, ["ls-files", "-s", "-z"]).pipe(
    Effect.map(
      ({ read }): ReadonlyMap<string, string> =>
        new Map(
          read.map((entry) => {
            const tab = entry.indexOf("\t");
            return [entry.slice(tab + 1), entry.slice(0, tab)];
          })
        )
    )
  );

const isInside = (path: string, folder: string) =>
  path.startsWith(`${folder}/`);

/**
 * What a call that was cut off took out of the index and no further: the folder's last commit has
 * it, and main still does. By path, as `ls-tree` says it, which `update-index` reads too.
 */
const takenHalfway = (dir: string) =>
  Effect.gen(function* takenHalfwayEffect() {
    const { read } = yield* gitNames(
      dir,
      [
        "diff",
        "--cached",
        "--no-renames",
        "--name-only",
        "--diff-filter=D",
        "-z",
        FOLDER,
      ],
      { accept: NO_COMMIT }
    );
    if (read.length === 0) {
      return [];
    }
    const inMain = new Set(
      (yield* gitNames(dir, ["ls-tree", "-r", "-z", "--name-only", MAIN])).read
    );
    const taken = new Set(read.filter((path) => inMain.has(path)));
    if (taken.size === 0) {
      return [];
    }
    const entries = yield* gitNames(dir, ["ls-tree", "-r", "-z", FOLDER]);
    return entries.read.flatMap((entry): (readonly [string, string])[] => {
      const tab = entry.indexOf("\t");
      const path = entry.slice(tab + 1);
      return taken.has(path) ? [[path, entry.slice(0, tab)]] : [];
    });
  });

/**
 * Puts back what `had` and the folder no longer has, while any file of ignore rules cannot be read:
 * a note renamed by hand would leave the vault under its old name, and could not come in under the
 * new one.
 */
const nothingLeaves = (dir: string, had: ReadonlyMap<string, string>) =>
  Effect.gen(function* nothingLeavesEffect() {
    const has = yield* staged(dir);
    const left = [...had].filter(
      ([path, entry]) => !has.has(path) && entry.startsWith("100")
    );
    if (left.length === 0) {
      return;
    }
    const others = yield* listNew(dir);
    const paths = [...had.keys(), ...has.keys(), ...others];
    const unread = yield* belowUnreadRules(dir, paths);
    if (unread.size === 0) {
      return;
    }
    yield* warnOfRules(dir, unread);
    // A new file in the place of a folder that stays, or the other way round, waits too.
    const clashes = [...has.keys()].filter((path) =>
      left.some(([gone]) => isInside(gone, path) || isInside(path, gone))
    );
    yield* git(dir, ["update-index", "-z", "--index-info"], {
      input: [
        ...clashes.map((path) => `0 ${"0".repeat(40)}\t${path}\0`),
        ...left.map(([path, entry]) => `${entry}\t${path}\0`),
      ].join(""),
    });
  });

/** What an entry of another repository inside the folder begins with in the index. */
const REPOSITORY = "160000 ";

/**
 * Takes the entries of repositories inside the folder out of the index: such a repository stays in
 * the folder and is never looked into. Read as bytes, since a name need not be UTF-8.
 */
const leaveRepositoriesOut = (dir: string) =>
  Effect.gen(function* leaveRepositoriesOutEffect() {
    const { stdout } = yield* git(dir, ["ls-files", "-s", "-z"]);
    const inside = stdout
      .toString("latin1")
      .split("\0")
      .flatMap((entry) =>
        entry.startsWith(REPOSITORY)
          ? [`${entry.slice(entry.indexOf("\t") + 1)}\0`]
          : []
      );
    if (inside.length > 0) {
      yield* git(dir, ["update-index", "--force-remove", "-z", "--stdin"], {
        input: Buffer.from(inside.join(""), "latin1"),
      });
    }
  });

/**
 * The folder's tree as it is now: every regular file, hidden and ignored ones excluded, no
 * symlinks. A file that cannot be read stays as the history has it, and nothing leaves while a file
 * of ignore rules cannot be read.
 */
export const folderTree = (dir: string) =>
  Effect.gen(function* folderTreeEffect() {
    yield* leaveRepositoriesOut(dir);
    yield* seeEveryFile(dir);
    const had = new Map([
      ...(yield* takenHalfway(dir)),
      ...(yield* staged(dir)),
    ]);
    yield* git(dir, ["add", "-u", "--ignore-errors"], { accept: UNREADABLE });
    yield* stageNew(dir);
    // Symlinks (120000) and nested repositories (160000) are not notes, and a device could not
    // hold them; they stay in the folder and out of the vault.
    const odd = [...(yield* staged(dir))].flatMap(([path, entry]) =>
      /^(?:120000|160000) /u.test(entry) ? [`${path}\0`] : []
    );
    if (odd.length > 0) {
      yield* git(
        dir,
        [
          "rm",
          "-q",
          "-f",
          "--cached",
          "--pathspec-from-file=-",
          "--pathspec-file-nul",
        ],
        { input: odd.join("") }
      );
    }
    yield* nothingLeaves(dir, had);
    return yield* gitText(dir, ["write-tree"]);
  });

/**
 * Git's text conversions, all off: line endings, `$Id$`, filters and encodings, whatever a
 * .gitattributes or the machine's own attributes file says. The last line of .git/info/attributes
 * outranks them all.
 */
const KEPT_AS_THEY_ARE = "* -text -ident -filter -working-tree-encoding";
const WHOLE = "obsidian.wholefiles";

const attributesOf = (dir: string) =>
  nodePath.join(dir, ".git", "info", "attributes");

const linesOf = (dir: string) =>
  Effect.promise(async () => {
    try {
      const text = await ownText(attributesOf(dir));
      return text === "" ? [] : text.trimEnd().split("\n");
    } catch {
      return [];
    }
  });

/** Whether the history holds the files' own bytes already, or `keepBytes` has to see to it. */
export const keepsBytes = (dir: string) =>
  Effect.gen(function* keepsBytesEffect() {
    const lines = yield* linesOf(dir);
    const whole = yield* gitText(dir, ["config", "--get", WHOLE], {
      accept: [1],
    });
    return lines.at(-1) === KEPT_AS_THEY_ARE && whole === "true";
  });

/**
 * Makes the history hold the files' own bytes. A vault from before may have converted text in it:
 * the next `folderTree` reads every file once more, and what differs is committed as it is on disk.
 * Nothing is lost, since the history keeps the converted text as the version before.
 */
export const keepBytes = (dir: string) =>
  Effect.gen(function* keepBytesEffect() {
    const lines = yield* linesOf(dir);
    yield* replaceFile(
      attributesOf(dir),
      `${[...lines, KEPT_AS_THEY_ARE].join("\n")}\n`
    );
    yield* forgetTheFiles(dir);
    yield* git(dir, ["config", WHOLE, "true"]);
  });

/** The same while the worker runs: `.git/info/attributes` may say something else by now. */
export const stillKeepBytes = (dir: string) =>
  Effect.gen(function* stillKeepBytesEffect() {
    const lines = yield* linesOf(dir);
    if (lines.at(-1) !== KEPT_AS_THEY_ARE) {
      yield* keepBytes(dir);
    }
  });
