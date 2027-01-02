// Puts two changes of one text together as git does, without a commit: what is tried here is in no
// history, so nothing of it can be brought back, and an erasing has nothing to look for. The texts lie
// in files for that moment, in a folder of the vault's `.git` that goes at once, and with the next
// start where the worker was stopped.
import { mkdir, rm, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import { git } from "./git.ts";

const folderOf = (dir: string) =>
  nodePath.join(dir, ".git", "obsidian-together");

/** Takes away what a stopped worker left. */
export const clearTogether = (dir: string) =>
  Effect.promise(async () => {
    await rm(folderOf(dir), { force: true, recursive: true });
  });

/** How many clashes git counts, or that it takes a text for no text. */
const CLASHES = Array.from({ length: 255 }, (_, index) => index + 1);

/**
 * `mine` and `theirs`, each a change of `before`, as one text, or undefined when they change the same
 * lines. Run it inside `exclusively`.
 */
export const together = (
  dir: string,
  texts: {
    readonly before: string;
    readonly mine: string;
    readonly theirs: string;
  }
) =>
  Effect.gen(function* togetherEffect() {
    const at = folderOf(dir);
    const files = [texts.mine, texts.before, texts.theirs].map(
      (text, index) => ({ path: nodePath.join(at, String(index)), text })
    );
    yield* clearTogether(dir);
    yield* Effect.promise(async () => {
      await mkdir(at, { mode: 0o700 });
      await Promise.all(
        files.map(async ({ path, text }) => {
          await writeFile(path, text, { mode: 0o600 });
        })
      );
    });
    const { exit, stdout } = yield* git(
      dir,
      ["merge-file", "-p", ...files.map(({ path }) => path)],
      { accept: CLASHES }
    );
    return exit === 0 ? stdout.toString("utf-8") : undefined;
  }).pipe(Effect.ensuring(clearTogether(dir)));
