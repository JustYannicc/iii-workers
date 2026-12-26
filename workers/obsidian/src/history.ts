// What the repository remembers: commits that touched the vault or one note, and what changed
// between two commits. Read-only; paths and ids only, never text.
import { Effect } from "effect";

import { gitFields, gitText } from "./git.ts";
import { MAIN } from "./repository.ts";

export interface Entry {
  readonly commit: string;
  readonly parents: readonly string[];
  readonly author: string;
  readonly time: string;
  readonly message: string;
}

const UNIT = "\u001F";

/** One record of `git log` in the format below. */
const entryOf = (record: string): Entry => {
  const [commit = "", parents = "", author = "", time = "", message = ""] =
    record.split(UNIT);
  return {
    author,
    commit,
    message,
    parents: parents.split(" ").filter((parent) => parent !== ""),
    time,
  };
};

/**
 * The entries with the parents their commits have: what is listed for one path names the commits
 * before it in that list instead.
 */
const withOwnParents = (dir: string, entries: readonly Entry[]) =>
  entries.length === 0
    ? Effect.succeed(entries)
    : gitText(dir, ["log", "--no-walk=unsorted", "--format=%H %P", "--stdin"], {
        input: entries.map(({ commit }) => `${commit}\n`).join(""),
      }).pipe(
        Effect.map((text) => {
          const parentsOf = new Map(
            text.split("\n").map((line) => {
              const [commit = "", ...parents] = line.split(" ");
              return [commit, parents.filter((parent) => parent !== "")];
            })
          );
          return entries.map((entry) => ({
            ...entry,
            parents: parentsOf.get(entry.commit) ?? entry.parents,
          }));
        })
      );

/**
 * Commits newest first, of the vault or of one path, at most `limit`, older than `before`. What two
 * devices wrote side by side has no order by parents, so an older page is the rest of the same list
 * after `before`; one that is not in the list goes on from its parents.
 */
export const historyOf = (
  dir: string,
  options: {
    readonly path?: string;
    readonly limit: number;
    readonly before?: string;
  }
) =>
  Effect.gen(function* historyOfEffect() {
    const { before, limit, path } = options;
    const log = (from: string, most: readonly string[]) =>
      gitFields(
        dir,
        [
          "log",
          "-z",
          `--format=%H${UNIT}%P${UNIT}%an${UNIT}%aI${UNIT}%s`,
          ...most,
          from,
          // Git leaves out a side of a merge that a note did not take over, and with it the version
          // that was turned down in a conflict; this keeps it, and still no merge that says nothing
          // new. It would list one side after the other, not the newest first.
          ...(path === undefined
            ? []
            : ["--simplify-merges", "--date-order", "--", path]),
        ],
        { accept: [128] }
      ).pipe(Effect.map((records) => records.map(entryOf)));
    const most = [`--max-count=${limit}`];
    const page = Effect.gen(function* pageEffect() {
      if (before === undefined) {
        return yield* log(MAIN, most);
      }
      const all = yield* log(MAIN, []);
      const at = all.findIndex(({ commit }) => commit === before);
      return at === -1
        ? yield* log(`${before}^@`, most)
        : all.slice(at + 1, at + 1 + limit);
    });
    return path === undefined
      ? yield* page
      : yield* withOwnParents(dir, yield* page);
  });

export interface Change {
  readonly path: string;
  /** The file's blob after the change, or null when it was deleted. */
  readonly blob: string | null;
}

const emptyTree = (dir: string) =>
  gitText(dir, ["hash-object", "-t", "tree", "--stdin"], { input: "" });

/** Every file that differs from `from` (undefined: from nothing) to `to`, path order. */
export const changesOf = (dir: string, from: string | undefined, to: string) =>
  Effect.gen(function* changesOfEffect() {
    const start = from ?? (yield* emptyTree(dir));
    const fields = yield* gitFields(dir, [
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      start,
      to,
    ]);
    const changes: Change[] = [];
    for (let at = 0; at + 1 < fields.length; at += 2) {
      // ":<old mode> <new mode> <old blob> <new blob> <status>", then the path.
      const header = (fields[at] ?? "").split(" ");
      const blob = header[3] ?? "";
      const status = header[4] ?? "";
      changes.push({
        blob: status === "D" ? null : blob,
        path: fields[at + 1] ?? "",
      });
    }
    return changes;
  });
