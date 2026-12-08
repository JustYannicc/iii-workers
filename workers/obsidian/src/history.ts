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

/** Commits newest first, of the vault or of one path, at most `limit`, older than `before`. */
export const historyOf = (
  dir: string,
  options: {
    readonly path?: string;
    readonly limit: number;
    readonly before?: string;
  }
) =>
  gitFields(
    dir,
    [
      "log",
      "-z",
      `--format=%H${UNIT}%P${UNIT}%an${UNIT}%aI${UNIT}%s`,
      `--max-count=${options.limit}`,
      ...(options.before === undefined ? [MAIN] : [`${options.before}^@`]),
      ...(options.path === undefined ? [] : ["--", options.path]),
    ],
    { accept: [128] }
  ).pipe(
    Effect.map((records) =>
      records.map((record): Entry => {
        const [
          commit = "",
          parents = "",
          author = "",
          time = "",
          message = "",
        ] = record.split(UNIT);
        return {
          author,
          commit,
          message,
          parents: parents.split(" ").filter((parent) => parent !== ""),
          time,
        };
      })
    )
  );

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
