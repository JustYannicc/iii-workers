// The private workers whose request paths still hold values, from before every private worker
// was held to it: scripts/request-paths-pending.json, each with what its paths may hold until it
// moves to connect's `params`, `ids` (opaque ids only) or `words` (a person's words can be there).
// `pnpm check:worker` holds the list exact both ways; this holds that it only shrinks:
//   node scripts/request-paths-pending.ts --since <ref>
// fails on a worker added to it, and on one relabelled from `words` to `ids`, which only moving
// its paths to `params` may make true, and then the worker comes off the list.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import type { Pending } from "./request-paths.ts";

export const PENDING_FILE = "scripts/request-paths-pending.json";

const PendingList = Schema.Record(
  Schema.String,
  Schema.Literals(["ids", "words"])
);

/** The list in a file's text; none when there is no text. */
export const pendingOf = (
  text: string | undefined
): ReadonlyMap<string, Pending> =>
  text === undefined
    ? new Map()
    : new Map(
        Object.entries(Schema.decodeUnknownSync(PendingList)(JSON.parse(text)))
      );

/** The list as the working tree has it. */
export const readPending = (root: string): ReadonlyMap<string, Pending> =>
  pendingOf(readFileSync(path.join(root, PENDING_FILE), "utf-8"));

/** What a change did to the list that it may not: each worker it added or relabelled to `ids`. */
export const growth = (
  before: ReadonlyMap<string, Pending>,
  after: ReadonlyMap<string, Pending>
): string[] =>
  [...after].flatMap(([worker, label]) => {
    const was = before.get(worker);
    if (was === undefined) {
      return [
        `${worker} was added to ${PENDING_FILE}, which only shrinks. Fix: send its path values through params, or say in its src/index.ts why its paths are ids only`,
      ];
    }
    return was === "words" && label === "ids"
      ? [
          `${worker} was relabelled from words to ids in ${PENDING_FILE}. Fix: move its paths to params and take it off the list; a label never changes to ids`,
        ]
      : [];
  });

const main = () => {
  const at = process.argv.indexOf("--since");
  const since = at === -1 ? undefined : process.argv[at + 1];
  if (since === undefined) {
    console.error(
      `Usage: node ${PENDING_FILE.replace(".json", ".ts")} --since <ref>`
    );
    process.exit(2);
  }
  const root = path.resolve(import.meta.dirname, "..");
  let before: string | undefined;
  try {
    before = execFileSync("git", ["show", `${since}:${PENDING_FILE}`], {
      cwd: root,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    // The change that adds the list has none to compare with.
    before = undefined;
  }
  if (before === undefined) {
    console.log(`${PENDING_FILE} is new since ${since}.`);
    return;
  }
  const was = pendingOf(before);
  const now = readPending(root);
  const problems = growth(was, now);
  const left = [...was.keys()].filter((worker) => !now.has(worker));
  if (left.length > 0) {
    console.log(`Off ${PENDING_FILE} since ${since}: ${left.join(", ")}.`);
  }
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`${PENDING_FILE} only shrank since ${since}.`);
};

if (import.meta.main) {
  main();
}
