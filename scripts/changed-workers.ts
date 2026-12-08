// The workers a change since <base> can affect, one folder per line: those whose folder changed,
// the workers that depend on them (`workspace:*`), and every worker when something they are all
// built from changed (packages/, the scripts, the lockfile, CI).
//   node scripts/changed-workers.ts origin/main
import { execFileSync } from "node:child_process";

import { readWorker, workerFolders } from "./registry.ts";
import { root, stop } from "./scaffold.ts";

/** A worker folder, its package name, and the packages it depends on. */
export interface Node {
  readonly folder: string;
  readonly name: string;
  readonly uses: readonly string[];
}

// Changes that reach no bundle and no run: prose.
const inert = /^(?:docs\/|[^/]+\.md$|LICENSE$|NOTICE$)/u;

export const affected = (
  changed: readonly string[],
  workers: readonly Node[]
): string[] => {
  const folders = new Set(workers.map((worker) => worker.folder));
  const hit = new Set<string>();
  for (const file of changed) {
    const folder = /^workers\/(?<folder>[^/]+)\//u.exec(file)?.groups?.folder;
    if (folder === undefined) {
      if (!inert.test(file)) {
        return [...folders].toSorted();
      }
    } else if (folders.has(folder)) {
      hit.add(folder);
    }
  }
  // Whoever uses a changed worker is built from it too.
  const folderOf = new Map(
    workers.map((worker) => [worker.name, worker.folder])
  );
  let grew = true;
  while (grew) {
    grew = false;
    for (const worker of workers) {
      if (
        !hit.has(worker.folder) &&
        worker.uses.some((used) => hit.has(folderOf.get(used) ?? ""))
      ) {
        hit.add(worker.folder);
        grew = true;
      }
    }
  }
  return [...hit].toSorted();
};

if (import.meta.main) {
  const [base] = process.argv.slice(2);
  if (base === undefined || base === "") {
    stop("usage: node scripts/changed-workers.ts <base-ref>");
  }
  const changed = execFileSync(
    "git",
    ["diff", "--name-only", `${base}...HEAD`],
    { cwd: root, encoding: "utf-8" }
  )
    .split("\n")
    .filter((line) => line !== "");
  for (const folder of affected(changed, workerFolders().map(readWorker))) {
    console.log(folder);
  }
}
