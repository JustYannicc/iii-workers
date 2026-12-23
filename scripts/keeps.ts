// A write that sounds like a deletion and is marked `"nobody_else"` says why nothing is lost for
// good (`keeps`), or it is `"deletes_for_good"`, which asks the person. A name is only a hint: it
// makes the author say it, and a function that deletes for good under another name is marked all the
// same. The writes from before the mark are listed in scripts/keeps-pending.json, per worker, which
// only shrinks. check-worker.ts applies it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import type { ActsFor } from "./on-behalf.ts";

export const KEEPS_PENDING_FILE = "scripts/keeps-pending.json";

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

/**
 * One worker's writes against its entries on the list: one that sounds like a deletion and does not
 * say why it is none fails unless it is listed, and a listed one that says it now, or is gone, fails
 * too.
 */
export const keepsProblems = (
  functions: readonly ActsFor[],
  listed: readonly string[] = []
): string[] => {
  const silent = functions.flatMap((fn) => (saysNothing(fn) ? [fn.id] : []));
  return [
    ...silent.flatMap((id) =>
      listed.includes(id)
        ? []
        : [
            `${id} sounds as if it takes something away ("${deletingWord(id)}") and is marked onBehalf: "nobody_else". Fix: keeps: "<in one sentence, why nothing is lost for good>" in its contract ("the service gives it back for 30 days"); or onBehalf: "deletes_for_good" when no bin, archive or version history gives it back whole, it swaps a whole collection or it cannot tell, and ask the person (person-approval)`,
          ]
    ),
    ...listed.flatMap((id) =>
      silent.includes(id)
        ? []
        : [
            `${KEEPS_PENDING_FILE} lists ${id}, which says what it loses now, or is gone. Fix: take it off the list`,
          ]
    ),
  ];
};

/** The writes that do not say it yet, per worker folder. */
export type KeepsPending = Readonly<Record<string, readonly string[]>>;

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Record(Schema.String, Schema.Array(Schema.String))
  )
);

/** The list as the working tree has it. */
export const readKeepsPending = (root: string): KeepsPending =>
  decode(readFileSync(path.join(root, KEEPS_PENDING_FILE), "utf-8"));

/** The list at `commit`; nothing when it had none, as before the change that adds it. */
export const keepsPendingAt = (
  root: string,
  commit: string
): KeepsPending | undefined => {
  const at = execFileSync(
    "git",
    ["ls-tree", "--name-only", commit, "--", KEEPS_PENDING_FILE],
    { cwd: root, encoding: "utf-8" }
  );
  return at.trim() === ""
    ? undefined
    : decode(
        execFileSync("git", ["show", `${commit}:${KEEPS_PENDING_FILE}`], {
          cwd: root,
          encoding: "utf-8",
        })
      );
};

/** What the list may not have: an entry `before` did not have, and a worker that is gone. */
export const pendingListProblems = (
  pending: KeepsPending,
  before: KeepsPending | undefined,
  workers: readonly string[]
): string[] =>
  Object.entries(pending).flatMap(([worker, ids]) => [
    ...(workers.includes(worker)
      ? []
      : [
          `${KEEPS_PENDING_FILE} lists writes of ${worker}, which is no worker. Fix: take them off the list`,
        ]),
    ...ids.flatMap((id) =>
      before === undefined || before[worker]?.includes(id) === true
        ? []
        : [
            `${id} was added to ${KEEPS_PENDING_FILE}, which only shrinks. Fix: keeps: "…" in its contract, or onBehalf: "deletes_for_good"`,
          ]
    ),
  ]);
