// Writes that could not land: each a commit on refs/conflicts/<id>, waiting for a person to say,
// path by path, which side to keep. A resolution is a commit with main and the kept write as its
// parents, so history shows both sides and nothing is lost.
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import { ChoicesIncomplete, ConflictNotFound } from "./contract/failures.ts";
import { absorbFolder, landTo } from "./folder.ts";
import { git, gitText } from "./git.ts";
import { same } from "./links.ts";
import {
  bareName,
  blobAt,
  commitTree,
  conflictRef,
  filesOf,
  headOf,
  isAncestor,
  mergeOf,
  pathsAt,
  treeOf,
  withOnly,
} from "./repository.ts";
import type { Author } from "./repository.ts";

export interface Conflict {
  readonly conflict: string;
  readonly commit: string;
  readonly author: string;
  readonly time: string;
  readonly paths: readonly string[];
  /** Of `paths`, the notes each side does not have: deleted there, or a folder of that name. */
  readonly missing: {
    readonly vault: readonly string[];
    readonly write: readonly string[];
  };
}

/**
 * A note that lost its name to a folder on the other side: Git calls it `X.md~<its commit>`. The
 * path it has there, or undefined for any other conflicting path.
 */
const displaced = (path: string, commit: string) =>
  path.endsWith(`~${commit}`) ? path.slice(0, -(commit.length + 1)) : undefined;

/** Of the conflicting `paths`, those `side` has no note for. */
const missingIn = (dir: string, side: string, paths: readonly string[]) =>
  Effect.gen(function* missingInEffect() {
    const missing: string[] = [];
    for (const path of paths) {
      const at = displaced(path, side) ?? path;
      if ((yield* blobAt(dir, side, at)) === undefined) {
        missing.push(path);
      }
    }
    return missing;
  });

/** Every waiting conflict, with the paths it conflicts on against main now. */
export const conflictsOf = (dir: string) =>
  Effect.gen(function* conflictsOfEffect() {
    const head = yield* headOf(dir);
    const listed = yield* gitText(dir, [
      "for-each-ref",
      "--format=%(refname:lstrip=2)%00%(objectname)%00%(authorname)%00%(authordate:iso-strict)",
      "refs/conflicts/",
    ]);
    const conflicts: Conflict[] = [];
    for (const row of listed === "" ? [] : listed.split("\n")) {
      const [conflict = "", commit = "", author = "", time = ""] =
        row.split("\0");
      // A write that conflicted once and landed on a retry is no longer waiting.
      if (head !== undefined && (yield* isAncestor(dir, commit, head))) {
        yield* git(dir, ["update-ref", "-d", conflictRef(conflict)], {
          accept: [1],
        });
        continue;
      }
      const merged =
        head === undefined ? undefined : yield* mergeOf(dir, head, commit);
      const paths = merged?.paths ?? [];
      // One that clashes with nothing any more and would change nothing: it landed another way.
      if (
        head !== undefined &&
        paths.length === 0 &&
        merged?.tree === (yield* treeOf(dir, head))
      ) {
        yield* git(dir, ["update-ref", "-d", conflictRef(conflict)], {
          accept: [1],
        });
        continue;
      }
      const missing = {
        vault: head === undefined ? [] : yield* missingIn(dir, head, paths),
        write: yield* missingIn(dir, commit, paths),
      };
      conflicts.push({ author, commit, conflict, missing, paths, time });
    }
    return conflicts;
  });

export interface Choice {
  readonly path: string;
  /** `vault`: main's version; `write`: the conflicting write's; `text`: the given text. */
  readonly keep: "vault" | "write" | "text";
  readonly text?: string | undefined;
}

/** A free name beside the folder for such a note, so choosing it loses neither. */
const besides = (path: string, conflict: string, taken: readonly string[]) => {
  const { dir, ext, name } = nodePath.posix.parse(path);
  const names = new Set(taken.map(same));
  const named = (again: string) =>
    nodePath.posix.join(dir, `${name} (conflict ${conflict}${again})${ext}`);
  let free = named("");
  for (let count = 2; names.has(same(free)); count += 1) {
    free = named(` ${count}`);
  }
  return free;
};

/**
 * Lands a conflict with a choice per conflicting path: the merge of main and the write, with
 * each conflicting path set as chosen. A note whose name is a folder on the other side is kept
 * beside that folder when its side is chosen. What an agent's or a hand's change had besides those
 * paths comes along; a device's waits without them (`landCommit`). Answers the paths as they are
 * now. Run it inside `exclusively`.
 */
export const resolveConflict = (
  dir: string,
  conflict: string,
  choices: readonly Choice[],
  author: Author
) =>
  Effect.gen(function* resolveConflictEffect() {
    const commit = yield* gitText(
      dir,
      ["rev-parse", "--verify", "-q", conflictRef(conflict)],
      { accept: [1] }
    );
    const head = yield* absorbFolder(dir);
    if (commit === "" || head === undefined) {
      return yield* new ConflictNotFound({ conflict });
    }
    const listed = yield* mergeOf(dir, head, commit);
    // By bare name: the ending of a displaced note's path changes whenever main does.
    const chosen = new Map(
      choices.map((choice) => [bareName(choice.path), choice])
    );
    const unanswered = (paths: readonly string[]) =>
      paths.filter((path) => !chosen.has(bareName(path)));
    if (unanswered(listed.paths).length > 0) {
      return yield* new ChoicesIncomplete({
        missing: unanswered(listed.paths),
      });
    }
    // Where the vault's version stays, the change is made without that file, whatever became of the
    // vault's since: it may be renamed, or clash with nothing any more, and must not take it then.
    // A note of the vault against a folder is not taken out here: the folder stays beside it.
    const files = yield* filesOf(dir, commit);
    const refused = new Set(
      files.filter((file) => chosen.get(file)?.keep === "vault")
    );
    const rest = files.filter((file) => !refused.has(file));
    const part =
      rest.length === 0 ? head : yield* withOnly(dir, commit, rest, author);
    const nothing: readonly string[] = [];
    const merged =
      part === head
        ? { paths: nothing, tree: yield* treeOf(dir, head) }
        : yield* mergeOf(dir, head, part);
    if (unanswered(merged.paths).length > 0) {
      return yield* new ChoicesIncomplete({
        missing: unanswered(merged.paths),
      });
    }
    const index = nodePath.join(dir, ".git", `obsidian-index-${randomUUID()}`);
    const env = { GIT_INDEX_FILE: index };
    const settled = [...refused];
    const tree = yield* Effect.gen(function* buildTree() {
      yield* git(dir, ["read-tree", merged.tree], { env });
      const lines: string[] = [];
      // A text given for a note that stopped clashing still is what the person wants there.
      const texts = rest.filter(
        (file) =>
          !merged.paths.includes(file) && chosen.get(file)?.keep === "text"
      );
      for (const path of [...merged.paths, ...texts]) {
        const choice = chosen.get(bareName(path));
        const side = choice?.keep === "vault" ? head : part;
        const ours = displaced(path, side);
        const from = ours ?? displaced(path, head) ?? displaced(path, part);
        const to =
          from === undefined
            ? path
            : besides(from, conflict, yield* pathsAt(dir, merged.tree));
        // Nothing when the side chosen has the folder, or deleted the note.
        const blob =
          choice?.keep === "text"
            ? yield* gitText(dir, ["hash-object", "-w", "--stdin"], {
                input: choice.text ?? "",
              })
            : yield* blobAt(dir, side, ours ?? path);
        if (to !== path || blob === undefined) {
          lines.push(`0 ${"0".repeat(40)}\t${path}`);
        }
        if (blob !== undefined) {
          lines.push(`100644 ${blob}\t${to}`);
        }
        settled.push(blob === undefined ? (from ?? path) : to);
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
    const resolution = yield* commitTree(
      dir,
      tree,
      [head, commit],
      `Resolve conflict ${conflict}`,
      author
    );
    yield* landTo(dir, resolution, head);
    yield* git(dir, ["update-ref", "-d", conflictRef(conflict)]);
    return { commit: resolution, paths: settled };
  });
