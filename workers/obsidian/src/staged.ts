// What of the folder is in the vault: every regular file as it is on disk, but for hidden files and
// what an ignore rule keeps out. The history holds the files' own bytes, whatever Git's attributes
// say (KEPT_AS_THEY_ARE).
import { readFile, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import { git, gitFields, gitText } from "./git.ts";
import { at } from "./in-the-way.ts";

/** `git add --ignore-errors` answers 1 when it left out files it could not read. */
const UNREADABLE = [1] as const;

/**
 * Tracks again each file whose tracking was switched off by hand (assume-unchanged,
 * skip-worktree) and that is there: a change to it would go unseen.
 */
const seeEveryFile = (dir: string) =>
  Effect.gen(function* seeEveryFileEffect() {
    const off = (yield* gitFields(dir, ["ls-files", "-v", "-z"])).filter(
      (entry) => /^[a-zS] /u.test(entry)
    );
    const there: string[] = [];
    for (const entry of off) {
      const path = entry.slice(2);
      const found = yield* at(dir, path);
      if (found.is !== "nothing") {
        there.push(`${path}\0`);
      }
    }
    if (there.length > 0) {
      for (const flag of ["--no-assume-unchanged", "--no-skip-worktree"]) {
        yield* git(dir, ["update-index", flag, "-z", "--stdin"], {
          input: there.join(""),
        });
      }
    }
  });

/**
 * Stages the files the vault does not have yet: none an ignore rule names, none hidden, even where
 * a rule takes one in again (`!.env`). Another repository inside the folder is listed as `Name/`,
 * not its files, and is left alone.
 */
const stageNew = (dir: string) =>
  Effect.gen(function* stageNewEffect() {
    const listed = yield* gitFields(dir, [
      "ls-files",
      "-z",
      "--others",
      "--exclude-standard",
      "--exclude=.*",
    ]);
    const files = listed.filter((path) => !path.endsWith("/"));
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
 * The folder's tree as it is now: every regular file, hidden and ignored ones excluded, no
 * symlinks. A file that cannot be read stays as the history has it.
 */
export const folderTree = (dir: string) =>
  Effect.gen(function* folderTreeEffect() {
    yield* seeEveryFile(dir);
    yield* git(dir, ["add", "-u", "--ignore-errors"], { accept: UNREADABLE });
    yield* stageNew(dir);
    // Symlinks (120000) and nested repositories (160000) are not notes, and a device could not
    // hold them; they stay in the folder and out of the vault.
    const staged = yield* gitFields(dir, ["ls-files", "-s", "-z"]);
    const odd = staged
      .filter((entry) => /^(?:120000|160000) /u.test(entry))
      .map((entry) => entry.slice(entry.indexOf("\t") + 1));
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
        {
          input: odd.map((path) => `${path}\0`).join(""),
        }
      );
    }
    return yield* gitText(dir, ["write-tree"]);
  });

/**
 * Git's text conversions, all off: line endings, `$Id$`, filters and encodings, whatever a
 * .gitattributes or the machine's own attributes file says. The last line of .git/info/attributes
 * outranks them all.
 */
const KEPT_AS_THEY_ARE = "* -text -ident -filter -working-tree-encoding";
const WHOLE = "obsidian.wholefiles";

/**
 * Makes the history hold the files' own bytes. A vault from before may have converted text in it:
 * then every file is read once more, and what differs is committed as it is on disk. Nothing is
 * lost, since the history keeps the converted text as the version before. Answers whether it read
 * them.
 */
export const keepBytes = (dir: string) =>
  Effect.gen(function* keepBytesEffect() {
    const file = nodePath.join(dir, ".git", "info", "attributes");
    const lines = yield* Effect.promise(async () => {
      try {
        const text = await readFile(file, "utf-8");
        return text.trimEnd().split("\n");
      } catch {
        return [];
      }
    });
    const whole = yield* gitText(dir, ["config", "--get", WHOLE], {
      accept: [1],
    });
    if (lines.at(-1) === KEPT_AS_THEY_ARE && whole === "true") {
      return false;
    }
    yield* Effect.promise(async () => {
      await writeFile(file, `${[...lines, KEPT_AS_THEY_ARE].join("\n")}\n`);
    });
    yield* git(dir, ["add", "--renormalize", "--ignore-errors", "--", "."], {
      accept: UNREADABLE,
    });
    yield* git(dir, ["config", WHOLE, "true"]);
    return true;
  });
