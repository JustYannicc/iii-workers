// The vault's Git repository and how a change lands. `refs/heads/main` is the truth. Every write,
// an agent's or a device's, is a commit on the revision the writer saw, merged into main and
// landed with a compare-and-swap on the ref, under one lock: iii runs one process per worker name,
// so the lock is the single writer and the ref check its second guard. A write whose merge
// conflicts lands nothing and is kept on refs/conflicts/ for a person. The folder follows main in
// folder.ts.
import { createHash, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import nodePath from "node:path";

import { Effect, Semaphore } from "effect";

import { BadPath } from "./contract/failures.ts";
import { git, gitFields, gitText } from "./git.ts";
import type { GitFailed } from "./git.ts";
import { same } from "./links.ts";

export const MAIN = "refs/heads/main";
// check-public: allow-next-line a placeholder under .invalid, the domain reserved for exactly that
const START = { email: "start@obsidian.invalid", name: "Vault" };
const lock = Semaphore.makeUnsafe(1);

/** Runs `effect` as the vault's only writer. */
export const exclusively = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  lock.withPermits(1)(effect);

export interface Author {
  readonly name: string;
  readonly email: string;
}

export interface Edit {
  readonly path: string;
  /** The file's new bytes, or null to delete it. */
  readonly content: Buffer | null;
}

export type Landing =
  | {
      readonly status: "landed";
      readonly head: string;
      readonly commit: string;
      /** Main moved; false when it already had the commit. */
      readonly moved: boolean;
    }
  | {
      readonly status: "conflict";
      readonly head: string;
      readonly commit: string;
      readonly conflict: string;
      readonly paths: readonly string[];
    };

const identity = (author: Author): Record<string, string> => ({
  GIT_AUTHOR_EMAIL: author.email,
  GIT_AUTHOR_NAME: author.name,
  GIT_COMMITTER_EMAIL: author.email,
  GIT_COMMITTER_NAME: author.name,
});

/** A ref's commit, or undefined when it does not exist. */
export const refOf = (dir: string, ref: string) =>
  gitText(dir, ["rev-parse", "--verify", "-q", ref], { accept: [1] }).pipe(
    Effect.map((oid) => (oid === "" ? undefined : oid))
  );

/** main's commit, or undefined before the first one. */
export const headOf = (dir: string) => refOf(dir, MAIN);

/**
 * The commit a device with nothing yet edits on: an empty tree with no parent, the same every time
 * (fixed name and date), so a retry of its push makes the same commit. Its history shares nothing
 * with main, so a note the device adds that main also has meets as a conflict, never an
 * overwrite, whatever main started with.
 */
export const emptyStart = (dir: string) =>
  Effect.gen(function* emptyStartEffect() {
    const tree = yield* gitText(dir, ["hash-object", "-t", "tree", "--stdin"], {
      input: "",
    });
    return yield* gitText(
      dir,
      ["commit-tree", tree, "-m", "A device's empty start"],
      {
        env: {
          ...identity(START),
          GIT_AUTHOR_DATE: "1970-01-01T00:00:00Z",
          GIT_COMMITTER_DATE: "1970-01-01T00:00:00Z",
        },
      }
    );
  });

/** Whether `ancestor` is in `of`'s history (or is it). */
export const isAncestor = (dir: string, ancestor: string, of: string) =>
  git(dir, ["merge-base", "--is-ancestor", ancestor, of], { accept: [1] }).pipe(
    Effect.map(({ exit }) => exit === 0)
  );

export const treeOf = (dir: string, commit: string) =>
  gitText(dir, ["rev-parse", `${commit}^{tree}`]);

export const commitTree = (
  dir: string,
  tree: string,
  parents: readonly string[],
  message: string,
  author: Author
) =>
  gitText(
    dir,
    [
      "commit-tree",
      tree,
      ...parents.flatMap((parent) => ["-p", parent]),
      "-F",
      "-",
    ],
    { env: identity(author), input: message }
  );

/** Moves main from `from` (undefined: unborn) to `to`, only if it is still at `from`. */
export const moveMain = (dir: string, to: string, from: string | undefined) =>
  git(dir, ["update-ref", MAIN, to, from ?? ""]);

const hashed = (operation: string) =>
  createHash("sha256").update(operation).digest("hex").slice(0, 40);

export const conflictRef = (id: string) => `refs/conflicts/${id}`;

/** A conflict's id: the first 12 characters of the waiting commit. */
export const conflictId = (commit: string) => commit.slice(0, 12);

/** What an operation's request was, so the same id cannot be reused for another request. */
export const fingerprint = (
  base: string | undefined,
  edits: readonly Edit[]
) => {
  const hash = createHash("sha256").update(base ?? "");
  for (const edit of edits.toSorted((a, b) => a.path.localeCompare(b.path))) {
    hash.update(`\0${edit.path}\0`);
    hash.update(edit.content ?? "\u0001deleted");
  }
  return hash.digest("hex");
};

/** The commit an operation already made and the fingerprint of its request, if it made one. */
export const receiptOf = (dir: string, operation: string) =>
  Effect.gen(function* receiptOfEffect() {
    const commit = yield* refOf(dir, `refs/operations/${hashed(operation)}`);
    const print = yield* refOf(dir, `refs/fingerprints/${hashed(operation)}`);
    const text =
      print === undefined
        ? ""
        : yield* gitText(dir, ["cat-file", "blob", print]);
    return commit === undefined ? undefined : { commit, fingerprint: text };
  });

/**
 * A tree of `edits` on `base`, built in an index of its own so the folder's index is untouched.
 * Without a base, on nothing.
 */
const treeWith = (
  dir: string,
  base: string | undefined,
  edits: readonly Edit[]
) =>
  Effect.gen(function* treeWithEffect() {
    const index = nodePath.join(dir, ".git", `obsidian-index-${randomUUID()}`);
    const env = { GIT_INDEX_FILE: index };
    return yield* Effect.gen(function* buildTree() {
      yield* git(
        dir,
        base === undefined ? ["read-tree", "--empty"] : ["read-tree", base],
        { env }
      );
      const lines: string[] = [];
      for (const edit of edits) {
        if (edit.content === null) {
          lines.push(`0 ${"0".repeat(40)}\t${edit.path}`);
        } else {
          const blob = yield* gitText(dir, ["hash-object", "-w", "--stdin"], {
            input: edit.content,
          });
          lines.push(`100644 ${blob}\t${edit.path}`);
        }
      }
      yield* git(dir, ["update-index", "-z", "--index-info"], {
        env,
        input: lines.map((line) => `${line}\0`).join(""),
      });
      return yield* gitText(dir, ["write-tree"], { env });
    }).pipe(
      Effect.ensuring(
        Effect.promise(async () => {
          await rm(index, { force: true });
        })
      )
    );
  });

/**
 * Refuses an edit that puts a file where the vault has a folder of files, or a folder where it has
 * a file, unless the same edits delete those: a tree cannot hold both, and Git would drop them
 * without a word. Two names of the vault's own that differ only in case are none of an edit's
 * business when it writes neither.
 */
const keepsOthers = (
  dir: string,
  base: string | undefined,
  edits: readonly Edit[]
) =>
  Effect.gen(function* keepsOthersEffect() {
    const written = edits.filter(({ content }) => content !== null);
    const writes = new Set(written.map(({ path }) => path));
    const deleted = new Set(
      edits.flatMap(({ content, path }) => (content === null ? [path] : []))
    );
    const files = new Map<string, string>();
    const folders = new Map<string, string>();
    for (const path of [
      ...(base === undefined || written.length === 0
        ? []
        : yield* pathsAt(dir, base)
      ).filter((each) => !deleted.has(each)),
      ...writes,
    ]) {
      files.set(same(path), path);
      for (
        let at = path.indexOf("/");
        at !== -1;
        at = path.indexOf("/", at + 1)
      ) {
        folders.set(same(path.slice(0, at)), path);
      }
    }
    for (const [key, path] of files) {
      const inside = folders.get(key);
      const asked = writes.has(path);
      // Of the paths under one name, the maps hold the written one, which came last.
      if (inside !== undefined && (asked || writes.has(inside))) {
        return yield* new BadPath({
          path: asked ? path : inside,
          reason: asked
            ? `the vault has a folder of that name, with ${JSON.stringify(inside)} in it`
            : `the vault has a file where its folder would be, ${JSON.stringify(path)}`,
        });
      }
    }
  });

/**
 * A commit of `edits` on `base`, recorded under the operation id with its request's fingerprint
 * before anything lands, so a retry lands this same commit and never applies the edits twice. A
 * request that changes nothing records `base` itself.
 */
export const commitEdits = (
  dir: string,
  input: {
    readonly base: string | undefined;
    readonly edits: readonly Edit[];
    readonly message: string;
    readonly author: Author;
    readonly operation: string;
    /**
     * The fingerprint to record for the request, when it is not the edits as committed (a device's
     * request, whose paths the vault may spell differently by the time it is retried).
     */
    readonly request?: string;
  }
) =>
  Effect.gen(function* commitEditsEffect() {
    yield* keepsOthers(dir, input.base, input.edits);
    const tree = yield* treeWith(dir, input.base, input.edits);
    const unchanged =
      input.base !== undefined && tree === (yield* treeOf(dir, input.base));
    const commit =
      unchanged && input.base !== undefined
        ? input.base
        : yield* commitTree(
            dir,
            tree,
            input.base === undefined ? [] : [input.base],
            `${input.message}\n\nOperation: ${input.operation}\n`,
            input.author
          );
    const print = yield* gitText(dir, ["hash-object", "-w", "--stdin"], {
      input: input.request ?? fingerprint(input.base, input.edits),
    });
    const id = hashed(input.operation);
    yield* git(dir, ["update-ref", `refs/fingerprints/${id}`, print]);
    yield* git(dir, ["update-ref", `refs/operations/${id}`, commit]);
    return commit;
  });

const merging = (
  dir: string,
  head: string,
  commit: string,
  renames: "false" | "true"
) =>
  gitFields(
    dir,
    [
      "-c",
      `merge.renames=${renames}`,
      "merge-tree",
      "--write-tree",
      "-z",
      "--name-only",
      "--no-messages",
      // A device's first push shares no history with main: its notes meet main's as additions.
      "--allow-unrelated-histories",
      head,
      commit,
    ],
    { accept: [1] }
  ).pipe(
    Effect.map(([tree = "", ...paths]) => ({
      paths: [...new Set(paths)],
      tree,
    }))
  );

/**
 * Paths a merge of `commit` into `head` conflicts on; empty when it merges cleanly. A change to a
 * note that was renamed on the other side follows the note when nothing clashes. When something
 * does, the merge is made again without looking for renames: a conflict then names each note as
 * the side that changed it does, and choosing a side finds it there.
 */
export const mergeOf = (dir: string, head: string, commit: string) =>
  Effect.gen(function* mergeOfEffect() {
    const following = yield* merging(dir, head, commit, "true");
    return following.paths.length === 0
      ? following
      : yield* merging(dir, head, commit, "false");
  });

/** Each file Git's raw output says was changed, with its new blob (all zeros: deleted). */
const rawChanges = (fields: readonly string[]) => {
  const changes: { readonly blob: string; readonly path: string }[] = [];
  let blob: string | undefined;
  for (const field of fields) {
    if (blob === undefined) {
      blob = /^:\d+ \d+ [0-9a-f]+ (?<to>[0-9a-f]+) [A-Z]/u.exec(field)?.groups
        ?.to;
    } else {
      changes.push({ blob, path: field });
      blob = undefined;
    }
  }
  return changes;
};

const RAW = ["-r", "--raw", "-z", "--no-renames", "--no-abbrev"];

/**
 * What `commit` changes, by whether main has already had it since the revision it was made on: sent
 * again and landed on its own, whatever became of it after.
 */
export const hadSince = (dir: string, head: string, commit: string) =>
  Effect.gen(function* hadSinceEffect() {
    const base = `${commit}^`;
    const made = rawChanges(
      yield* gitFields(dir, ["diff-tree", ...RAW, base, commit])
    );
    const landed = new Set(
      rawChanges(
        yield* gitFields(dir, [
          "log",
          "-m",
          "--format=",
          ...RAW,
          `${base}..${head}`,
        ])
      ).map(({ blob, path }) => `${blob} ${path}`)
    );
    const had: string[] = [];
    const open: string[] = [];
    for (const { blob, path } of made) {
      (landed.has(`${blob} ${path}`) ? had : open).push(path);
    }
    return { had, open };
  });

/**
 * Lands `commit` on main: nothing to do when main has it, a fast-forward when main is in its
 * history, else a merge with both as parents. A conflicting merge lands nothing and keeps the
 * commit on refs/conflicts/<id>; a commit that lands drops any conflict it was kept as. Moves main
 * only; the folder follows with `followMain` (folder.ts). Run it inside `exclusively`.
 */
export const landCommit = (
  dir: string,
  commit: string,
  author: Author
): Effect.Effect<Landing, GitFailed> =>
  Effect.gen(function* landCommitEffect() {
    const head = yield* headOf(dir);
    const conflict = conflictId(commit);
    const settled = git(dir, ["update-ref", "-d", conflictRef(conflict)], {
      accept: [1],
    });
    if (head === undefined) {
      yield* moveMain(dir, commit, undefined);
      return { commit, head: commit, moved: true, status: "landed" };
    }
    if (yield* isAncestor(dir, commit, head)) {
      yield* settled;
      return { commit, head, moved: false, status: "landed" };
    }
    if (yield* isAncestor(dir, head, commit)) {
      yield* moveMain(dir, commit, head);
      yield* settled;
      return { commit, head: commit, moved: true, status: "landed" };
    }
    const merged = yield* mergeOf(dir, head, commit);
    if (merged.paths.length > 0) {
      yield* git(dir, ["update-ref", conflictRef(conflict), commit]);
      return {
        commit,
        conflict,
        head,
        paths: merged.paths,
        status: "conflict",
      };
    }
    const merge = yield* commitTree(
      dir,
      merged.tree,
      [head, commit],
      "Merge",
      author
    );
    yield* moveMain(dir, merge, head);
    yield* settled;
    return { commit, head: merge, moved: true, status: "landed" };
  });

/** Every file path in `commit`'s tree. */
export const pathsAt = (dir: string, commit: string) =>
  gitFields(dir, ["ls-tree", "-r", "-z", "--name-only", commit]);

/** The bytes of `path` at `commit`, or undefined when it has no such file. */
export const fileAt = (dir: string, commit: string, path: string) =>
  git(dir, ["cat-file", "blob", `${commit}:${path}`], { accept: [128] }).pipe(
    Effect.map(({ exit, stdout }) => (exit === 0 ? stdout : undefined))
  );

/** The blob id of `path` at `commit`, or undefined. */
export const blobAt = (dir: string, commit: string, path: string) =>
  gitText(dir, ["rev-parse", "--verify", "-q", `${commit}:${path}`], {
    accept: [1, 128],
  }).pipe(Effect.map((oid) => (oid === "" ? undefined : oid)));
