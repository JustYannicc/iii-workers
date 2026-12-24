// A write that sounds like a deletion and is marked `"nobody_else"` says why nothing is lost for
// good (`keeps`), or it is `"deletes_for_good"`, which asks the person. A name is only a hint: it
// makes the author say it, and a function that deletes for good under another name is marked all the
// same. check-worker.ts applies it.
import type { ActsFor } from "./on-behalf.ts";

/** The words a function's name has when it takes something away, or puts something in its place. */
const WORDS = [
  "clear",
  "delete",
  "destroy",
  "discard",
  "disconnect",
  "drop",
  "empty",
  "erase",
  "forget",
  "prune",
  "purge",
  "remove",
  "replace",
  "reset",
  "revoke",
  "trash",
  "wipe",
];
const SOUNDS = new RegExp(`(?:^|[:-])(${WORDS.join("|")})(?:[:-]|$)`, "u");

/** The word in a function's id, after its worker's name, that sounds like a deletion. */
export const deletingWord = (id: string): string | undefined =>
  SOUNDS.exec(id.slice(id.indexOf("::") + 2))?.[1];

/** Whether a write has to say why nothing is lost for good, and does not. */
const saysNothing = (fn: ActsFor) =>
  fn.onBehalf === "nobody_else" &&
  !fn.readOnly &&
  !fn.event &&
  fn.keeps === undefined &&
  deletingWord(fn.id) !== undefined;

/** One worker's writes that sound like a deletion and do not say why nothing is lost. */
export const keepsProblems = (functions: readonly ActsFor[]): string[] =>
  functions.flatMap((fn) =>
    saysNothing(fn)
      ? [
          `${fn.id} sounds as if it takes something away ("${deletingWord(fn.id)}") and is marked onBehalf: "nobody_else". Fix: keeps: "<in one sentence, why nothing is lost for good>" in its contract ("the service gives it back for 30 days"); or onBehalf: "deletes_for_good" when no bin, archive or version history gives it back whole, it swaps a whole collection or it cannot tell, and ask the person (person-approval)`,
        ]
      : []
  );
