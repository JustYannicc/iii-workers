// Codemod: every worker's `dev` script checks III_URL (scripts/engine-check.ts) before it starts
// the worker, as `pnpm check:worker` requires. Rerunnable; `--check` only says what it would change.
//   node scripts/guard-dev.ts [--check]
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  DEV_GUARD,
  guardedDev,
  isGuardedDev,
  isRecord,
  text,
} from "./worker-shape.ts";

const root = path.resolve(import.meta.dirname, "..");
const check = process.argv.includes("--check");
const workers = path.join(root, "workers");
let changed = 0;
for (const name of readdirSync(workers).toSorted()) {
  const file = path.join(workers, name, "package.json");
  let source = "";
  try {
    source = readFileSync(file, "utf-8");
  } catch {
    continue;
  }
  const pkg: unknown = JSON.parse(source);
  const dev = text(
    isRecord(pkg) && isRecord(pkg.scripts) ? pkg.scripts.dev : undefined
  );
  if (dev === "" || isGuardedDev(dev)) {
    continue;
  }
  if (guardedDev(dev) === dev) {
    // Not a `node …` command: a person adds the --import by hand.
    process.stdout.write(
      `cannot guard workers/${name}: its dev does not start with \`node \`; add ${DEV_GUARD} by hand\n`
    );
    process.exitCode = 1;
    continue;
  }
  // A string replacement keeps the file's own formatting: the `"dev":` entry alone, with a
  // function so `$` in a command is kept as written.
  const next = source.replace(
    new RegExp(
      `"dev"\\s*:\\s*${JSON.stringify(dev).replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`,
      "u"
    ),
    () => `"dev": ${JSON.stringify(guardedDev(dev))}`
  );
  if (next === source) {
    process.stdout.write(
      `cannot guard workers/${name}: its "dev" entry is not where it was looked for; add ${DEV_GUARD} by hand\n`
    );
    process.exitCode = 1;
    continue;
  }
  changed += 1;
  process.stdout.write(
    `${check ? "would guard" : "guarded"} workers/${name}\n`
  );
  if (!check) {
    writeFileSync(file, next);
  }
}
process.stdout.write(
  `${changed} worker(s) ${check ? "to guard" : "guarded"}.\n`
);
if (check && changed > 0) {
  process.exitCode = 1;
}
