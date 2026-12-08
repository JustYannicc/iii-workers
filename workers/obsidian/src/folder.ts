// The vault folder follows main. `refs/obsidian/folder` records the commit the folder was last
// brought to, so the worker always knows what in the folder is a hand change (made on the machine,
// outside the worker) and what is merely behind main:
//
// - absorb: what differs from that commit is committed on it and landed like any write, so a hand
//   change is never lost (if it conflicts, it waits on refs/conflicts/ like any write);
// - follow: the folder is moved from that commit to main with a two-tree `read-tree -m -u`, which
//   leaves files nobody changed alone and refuses to overwrite one edited by hand meanwhile, then
//   the ref moves. A crash between moving main and following leaves the ref behind, and the next
//   call finishes the follow; nothing in the folder is ever reset.
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import { FolderUnavailable } from "./contract/failures.ts";
import { git, gitFields, gitText } from "./git.ts";
import {
  commitTree,
  exclusively,
  headOf,
  landCommit,
  moveMain,
  refOf,
  treeOf,
} from "./repository.ts";
import type { Author, Landing } from "./repository.ts";

const FOLDER = "refs/obsidian/folder";
const MARK = "obsidian.vault";
const SERVER: Author = {
  // check-public: allow-next-line a placeholder under .invalid, the domain reserved for exactly that
  email: "folder@obsidian.invalid",
  name: "Notes folder",
};

/** The folder's tree as it is now: every regular file, hidden ones excluded, no symlinks. */
const folderTree = (dir: string) =>
  Effect.gen(function* folderTreeEffect() {
    yield* git(dir, ["add", "-A"]);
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

/** Moves the folder from `from` to main, uninterrupted with the ref; false when a hand edit blocks it. */
const follow = (dir: string, from: string, to: string) =>
  Effect.uninterruptible(
    Effect.gen(function* followEffect() {
      const moved = yield* git(dir, ["read-tree", "-m", "-u", from, to], {
        accept: [128],
      });
      if (moved.exit !== 0) {
        return false;
      }
      yield* git(dir, ["update-ref", FOLDER, to]);
      return true;
    })
  );

/**
 * Lands the folder's hand changes and brings the folder to main. Run it inside `exclusively`.
 * Returns main's commit.
 */
export const absorbFolder = (dir: string) =>
  Effect.gen(function* absorbFolderEffect() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const tree = yield* folderTree(dir);
      const head = yield* headOf(dir);
      if (head === undefined) {
        const first = yield* commitTree(
          dir,
          tree,
          [],
          "Start the vault's history",
          SERVER
        );
        yield* moveMain(dir, first, undefined);
        yield* git(dir, ["update-ref", FOLDER, first]);
        return first;
      }
      if (tree === (yield* treeOf(dir, head))) {
        yield* git(dir, ["update-ref", FOLDER, head]);
        return head;
      }
      const base = (yield* refOf(dir, FOLDER)) ?? head;
      let from = base;
      if (tree !== (yield* treeOf(dir, base))) {
        from = yield* commitTree(
          dir,
          tree,
          [base],
          "Changes made in the folder",
          SERVER
        );
        yield* landCommit(dir, from, SERVER);
      }
      const now = yield* headOf(dir);
      if (now === undefined || (yield* follow(dir, from, now))) {
        return now ?? from;
      }
      // A file changed by hand while the folder followed: absorb that too, and try again.
    }
    return yield* new FolderUnavailable({ code: "folder-busy" });
  });

/** Lands `commit` (absorbing hand changes first) and brings the folder to main. */
export const land = (dir: string, commit: string, author: Author) =>
  Effect.gen(function* landEffect() {
    yield* absorbFolder(dir);
    const landing: Landing = yield* landCommit(dir, commit, author);
    yield* absorbFolder(dir);
    return landing;
  });

/** Moves main from `from` to `to` (a resolution) and brings the folder along. */
export const landTo = (dir: string, to: string, from: string) =>
  Effect.gen(function* landToEffect() {
    yield* moveMain(dir, to, from);
    yield* absorbFolder(dir);
  });

const opened = new Set<string>();

/**
 * Makes the folder a repository the worker owns, or checks that it already is: one the worker
 * made (marked in its config) with main checked out. A folder that already holds another Git
 * repository is refused, never taken over. Once per process it clears the lock a stopped process
 * may have left (this process is the only writer) and absorbs the folder's hand changes.
 */
export const openRepository = (dir: string) =>
  Effect.gen(function* openRepositoryEffect() {
    if (opened.has(dir)) {
      return yield* headOf(dir);
    }
    return yield* exclusively(
      Effect.gen(function* openOnce() {
        const fresh = !existsSync(nodePath.join(dir, ".git"));
        if (fresh) {
          yield* git(dir, ["init", "-q", "-b", "main"]);
        }
        const marked = yield* gitText(dir, ["config", "--get", MARK], {
          accept: [1],
        });
        if (marked !== "true") {
          const refs = yield* gitText(dir, ["for-each-ref"]);
          if (refs !== "") {
            return yield* new FolderUnavailable({
              code: "existing-git-repository",
            });
          }
          for (const [key, value] of [
            ["core.autocrlf", "false"],
            ["core.precomposeunicode", "true"],
            ["core.quotepath", "false"],
            ["gc.auto", "0"],
          ] as const) {
            yield* git(dir, ["config", key, value]);
          }
          // Hidden files and folders (.obsidian, .trash, .DS_Store) stay out of the vault.
          yield* Effect.promise(async () => {
            await writeFile(
              nodePath.join(dir, ".git", "info", "exclude"),
              ".*\n"
            );
          });
          yield* git(dir, ["symbolic-ref", "HEAD", "refs/heads/main"]);
          yield* git(dir, ["config", MARK, "true"]);
        }
        const branch = yield* gitText(dir, ["symbolic-ref", "-q", "HEAD"], {
          accept: [1],
        });
        if (branch !== "refs/heads/main") {
          return yield* new FolderUnavailable({ code: "head-not-main" });
        }
        yield* Effect.promise(async () => {
          await rm(nodePath.join(dir, ".git", "index.lock"), { force: true });
        });
        const head = yield* absorbFolder(dir);
        opened.add(dir);
        return head;
      })
    );
  });
