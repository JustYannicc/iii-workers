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
import { rm } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import { FolderUnavailable } from "./contract/failures.ts";
import type { BadPath } from "./contract/failures.ts";
import { git, GitFailed, gitText, gitUnavailable } from "./git.ts";
import { nothingInTheWay, rulesAreKnown } from "./in-the-way.ts";
import {
  commitTree,
  FOLDER,
  exclusively,
  headOf,
  isAncestor,
  landCommit,
  mergeOf,
  moveMain,
  refOf,
  treeOf,
} from "./repository.ts";
import type { Author, Finish, Landing } from "./repository.ts";
import { folderTree, keepBytes, keepsBytes, stillKeepBytes } from "./staged.ts";
import { clearTogether } from "./together.ts";
import { replaceFile } from "./whole-file.ts";

const MARK = "obsidian.vault";
const SERVER: Author = {
  // check-public: allow-next-line a placeholder under .invalid, the domain reserved for exactly that
  email: "folder@obsidian.invalid",
  name: "Notes folder",
};

interface Followed {
  readonly moved: boolean;
  readonly path?: string;
}

/**
 * Moves the folder from `from` to main, uninterrupted with the ref. Answers whether it did, and the
 * file in the way when it knows one.
 */
const follow = (dir: string, from: string, to: string) =>
  Effect.uninterruptible(
    Effect.gen(function* followEffect(): Effect.gen.Return<
      Followed,
      BadPath | GitFailed
    > {
      // What main has landed already comes, also to a note that is gone by hand: nothing is there.
      yield* nothingInTheWay(dir, from, to, "its own text", true);
      const read = yield* git(dir, ["read-tree", "-m", "-u", from, to], {
        accept: [1, 128],
      });
      if (read.exit !== 0) {
        return { moved: false };
      }
      yield* git(dir, ["update-ref", FOLDER, to]);
      return { moved: true };
    }).pipe(
      Effect.catchTag("BadPath", ({ path }) =>
        Effect.succeed({ moved: false, path })
      )
    )
  );

/** The folder cannot follow: the file in the way when one is known, and what has landed already. */
const busy = (code: string, path?: string, landed?: string) => {
  const why = path === undefined ? { code } : { code, path };
  return new FolderUnavailable(landed === undefined ? why : { ...why, landed });
};

const HAND = "Changes made in the folder";

/**
 * Lands the change a worker had recorded for the folder and was stopped before landing: also when
 * the folder is back at what main has, so that the version in between stays in the history.
 */
const landRecorded = (dir: string) =>
  Effect.gen(function* landRecordedEffect() {
    const recorded = yield* refOf(dir, FOLDER);
    const head = yield* headOf(dir);
    if (
      recorded !== undefined &&
      head !== undefined &&
      recorded !== head &&
      !(yield* isAncestor(dir, recorded, head))
    ) {
      yield* landCommit(dir, recorded, SERVER);
    }
  });

/**
 * Lands the folder's hand changes, as a commit that says `what`, and brings the folder to main. Run
 * it inside `exclusively`. Returns main's commit.
 */
export const absorbFolder = (dir: string, what = HAND) =>
  Effect.gen(function* absorbFolderEffect() {
    yield* stillKeepBytes(dir);
    let inTheWay: string | undefined;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const tree = yield* folderTree(dir);
      yield* landRecorded(dir);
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
        from = yield* commitTree(dir, tree, [base], what, SERVER);
        // Said before it lands: a worker stopped in between takes what changes next as made on it.
        yield* git(dir, ["update-ref", FOLDER, from]);
      }
      if (!(yield* isAncestor(dir, from, head))) {
        yield* landCommit(dir, from, SERVER);
      }
      const now = yield* headOf(dir);
      if (now === undefined) {
        return from;
      }
      const followed = yield* follow(dir, from, now);
      if (followed.moved) {
        return now;
      }
      inTheWay = followed.path;
      // A file changed by hand while the folder followed: absorb that too, and try again.
    }
    return yield* busy("folder-busy", inTheWay);
  });

/** Brings the folder to `head`, which main has: a failure says that the change is made. */
const bringAlong = (dir: string, head: string) =>
  absorbFolder(dir).pipe(
    Effect.mapError((failure) => {
      const { code, path } =
        failure instanceof GitFailed ? gitUnavailable(failure) : failure;
      return busy(code, path, head);
    })
  );

/**
 * Lands `commit` (absorbing hand changes first) and brings the folder to main. Fails with BadPath,
 * landing nothing, when the folder holds something in its way that the history does not, or a rule
 * that cannot be read might keep out what it adds. `resent` as for `landCommit`.
 */
export const land = (
  dir: string,
  commit: string,
  author: Author,
  resent = false,
  finish?: Finish
) =>
  Effect.gen(function* landEffect() {
    const head = yield* absorbFolder(dir);
    // What would land: the commit itself, or its merge with what changed since; a conflict lands
    // nothing.
    const next = (yield* isAncestor(dir, head, commit))
      ? { paths: [], tree: commit }
      : yield* mergeOf(dir, head, commit);
    if (next.paths.length === 0) {
      yield* rulesAreKnown(dir, head, next.tree);
      yield* nothingInTheWay(dir, head, next.tree);
    }
    const landing: Landing = yield* landCommit(
      dir,
      commit,
      author,
      resent,
      finish
    );
    if (landing.status === "landed" && landing.moved) {
      yield* bringAlong(dir, landing.head);
    }
    return landing;
  });

/** Moves main from `from` to `to` (a resolution) and brings the folder along, as `land` does. */
export const landTo = (dir: string, to: string, from: string) =>
  Effect.gen(function* landToEffect() {
    yield* rulesAreKnown(dir, from, to, "any text");
    yield* nothingInTheWay(dir, from, to, "any text");
    yield* moveMain(dir, to, from);
    yield* bringAlong(dir, to);
  });

/**
 * Lands what was changed by hand before the history held the files' own bytes, as what it is, and
 * leaves the folder alone. Read with Git's conversions still on, so a file nobody changed is not
 * one of them.
 */
const landHandChanges = (dir: string) =>
  Effect.gen(function* landHandChangesEffect() {
    const base = (yield* refOf(dir, FOLDER)) ?? (yield* headOf(dir));
    if (base === undefined) {
      return;
    }
    const tree = yield* folderTree(dir);
    if (tree !== (yield* treeOf(dir, base))) {
      const commit = yield* commitTree(dir, tree, [base], HAND, SERVER);
      yield* landCommit(dir, commit, SERVER);
      yield* git(dir, ["update-ref", FOLDER, commit]);
    }
  }).pipe(
    // A conversion that fails must not lock the vault: the change comes in with the files' bytes.
    Effect.catchTag("GitFailed", () => Effect.void)
  );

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
          yield* replaceFile(
            nodePath.join(dir, ".git", "info", "exclude"),
            ".*\n"
          );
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
        yield* clearTogether(dir);
        const kept = yield* keepsBytes(dir);
        if (!kept) {
          yield* landHandChanges(dir);
          yield* keepBytes(dir);
        }
        const head = yield* absorbFolder(
          dir,
          kept ? HAND : "Keep the files as they are on disk"
        );
        opened.add(dir);
        return head;
      })
    );
  });
