// Where this branch left main, for the lists that only shrink. When git cannot say (no origin/main,
// a clone cut short), a list compared with nothing would let every addition pass, so that is a
// problem of its own.
import { Result } from "effect";

import { mergeBase } from "./lint-since.ts";

const SINCE = "--since";

/**
 * What `check:worker` is asked: the folders to check, and `--since <ref>` for another commit than
 * the one this branch left origin/main at. Only the templates' check passes it (HEAD): its job
 * checks out one commit, and its copies are held against that.
 */
export const askedOf = (argv: readonly string[]) => {
  const at = argv.indexOf(SINCE);
  const main = at === -1 ? "origin/main" : (argv[at + 1] ?? "");
  const folders = at === -1 ? argv : argv.toSpliced(at, 2);
  return { folders, main };
};

/** The commit this branch left `main` at, or why the lists cannot be compared. */
export const leftMain = (
  root: string,
  main = "origin/main"
): Result.Result<string, string> =>
  Result.try({
    catch: (cause) =>
      `git cannot say where this branch left ${main} (${cause instanceof Error ? cause.message : String(cause)}), so nothing tells whether a list that only shrinks has grown. Fix: git fetch origin main, with the whole history (git fetch --unshallow in a clone cut short)`,
    try: () => mergeBase(root, main),
  });
