// What a person has to put right in the folder, said in the log: once in the life of the worker,
// since every call meets it again.
import { Effect } from "effect";

import { keptOut } from "./rules.ts";

const said = new Set<string>();

/** Logs a warning about one vault, unless it was said already. */
export const warnOnce = (dir: string, warning: string) =>
  Effect.suspend(() => {
    const key = `${dir}\0${warning}`;
    if (said.has(key)) {
      return Effect.void;
    }
    said.add(key);
    return Effect.logWarning(`markdown-notes: ${warning}`);
  });

/** A note in a folder: a rule for folders (`Private/`) names one only by what is in it. */
const noteIn = (folder: string) => `${folder}/note.md`;

/**
 * Says which folders count as empty since their names are not UTF-8. One an ignore rule keeps out,
 * or may keep out, is only counted: its name is its owner's, and renamed it would stay out.
 */
export const warnOfUnnamed = (dir: string, folders: readonly string[]) =>
  Effect.gen(function* warnOfUnnamedEffect() {
    const out = yield* keptOut(dir, folders.map(noteIn));
    const named = folders.filter((folder) => !out.has(noteIn(folder)));
    for (const folder of named) {
      yield* warnOnce(
        dir,
        `the folder ${JSON.stringify(folder)} counts as empty, since its name is not UTF-8; rename it to bring its notes in`
      );
    }
    const below = folders.length - named.length;
    if (below > 0) {
      yield* warnOnce(
        dir,
        `${below} ${below === 1 ? "folder" : "folders"} below an ignore rule, or below rules that cannot be read, whose name is not UTF-8`
      );
    }
  });
