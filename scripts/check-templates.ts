// The proof that a new worker starts correct: scaffold one worker and one service from the
// templates, exactly as a thread would, and run every check on the untouched copies. If a
// template or a scaffold script drifts from the conventions, this fails before anyone copies it.
// Lint, the lint counts and the worker rules judge the copies alone: the rest of the repository is
// for `pnpm check` and `pnpm check:worker`.
// The copies are removed afterwards, and the lockfile and README put back.
//   pnpm check:templates
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { OXLINT_FLAGS } from "./lint-counts-core.ts";
import { lintCap } from "./scope.ts";
import { helperFirst, optOutReason } from "./trace-payloads.ts";

const root = path.resolve(import.meta.dirname, "..");
const WORKER = "probe-worker";
const SERVICE = "probe-service";
const COPIES = [`workers/${WORKER}`, `workers/${SERVICE}`];
// What scaffolding and the checks write besides the two folders.
const RESTORED = ["pnpm-lock.yaml", "README.md"];

// What is running, so a failure can name it.
let step = "";
const begin = (what: string) => {
  step = what;
  console.log(`\n$ ${what}`);
};
const runWith = (
  env: Readonly<Record<string, string>>,
  command: string,
  ...args: string[]
) => {
  begin([command, ...args].join(" "));
  execFileSync(command, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
};
const run = (command: string, ...args: string[]) => {
  runWith({}, command, ...args);
};

const dirty = execFileSync(
  "git",
  ["status", "--porcelain", "--", ...RESTORED, ...COPIES],
  { cwd: root, encoding: "utf-8" }
);
if (dirty.trim() !== "") {
  console.error(
    `check:templates writes ${RESTORED.join(", ")} and workers/${WORKER}, workers/${SERVICE}, and puts them back after; commit or set aside these changes first:\n${dirty}`
  );
  process.exit(2);
}

let failed = false;
// Where this run keeps its own git index; removed when the run ends, whatever happened.
let indexDir: string | undefined;
try {
  run("pnpm", "new-worker", WORKER, "Probes that a new worker starts correct.");
  run("pnpm", "new-service", SERVICE, "Probe Service");
  // A copy is a new worker: its payloads start off, whatever its template says of its own.
  begin("trace payloads are off in the copies");
  for (const folder of [WORKER, SERVICE]) {
    const entry = readFileSync(
      path.join(root, "workers", folder, "src", "index.ts"),
      "utf-8"
    );
    if (optOutReason(entry) !== undefined || !helperFirst(entry)) {
      console.error(
        `workers/${folder}/src/index.ts does not start with import "iii-effect/private": a new worker would keep trace payloads on. Fix the template's opt-out line or withoutOptOut in scripts/trace-payloads.ts`
      );
      throw new Error("payloads on in a copy");
    }
  }
  // What `pnpm check` runs, on the copies.
  const { env, threads } = lintCap();
  runWith(
    env,
    "pnpm",
    "exec",
    "ultracite",
    "check",
    ...OXLINT_FLAGS,
    ...threads,
    ...COPIES
  );
  run("node", "scripts/lint-counts.ts", "--in", ...COPIES);
  // check:public reads git's objects: the copies, staged in an index of this run's own, are read
  // as they would be committed, and the checkout's own index is left alone.
  begin("git add, in an index of its own");
  indexDir = mkdtempSync(path.join(tmpdir(), "templates-"));
  const index = path.join(indexDir, "index");
  copyFileSync(
    path.resolve(
      root,
      execFileSync("git", ["rev-parse", "--git-path", "index"], {
        cwd: root,
        encoding: "utf-8",
      }).trim()
    ),
    index
  );
  const staged = { ...process.env, GIT_INDEX_FILE: index };
  execFileSync("git", ["add", "-A", "--", ...RESTORED, ...COPIES], {
    cwd: root,
    env: staged,
  });
  // The template job checks out one commit, so origin/main is absent. Use the source commit's
  // pins explicitly, and check only what the scaffold changed against it: the copies and the
  // files it restores. The rest of the tree is the static job's, against the merge base's pins,
  // so the source commit's pins never exempt a file of the repository here.
  const changed = execFileSync(
    "git",
    ["diff", "--cached", "--name-only", "--no-renames", "-z", "HEAD"],
    { cwd: root, encoding: "utf-8", env: staged }
  )
    .split("\0")
    .filter((file) => file !== "");
  if (changed.length === 0) {
    throw new Error(
      "the scaffold changed no file: nothing for check:public to read"
    );
  }
  begin(
    `pnpm check:public --staged <${changed.length} files the scaffold changed> --since HEAD`
  );
  execFileSync(
    "pnpm",
    ["check:public", "--staged", ...changed, "--since", "HEAD"],
    { cwd: root, env: staged, stdio: "inherit" }
  );
  // Every worker is read, since some rules compare them; only what names a copy counts here. The
  // lists that only shrink are held against the source commit too, for the same reason.
  run(
    "node",
    "scripts/check-worker.ts",
    "--only",
    WORKER,
    SERVICE,
    "--since",
    "HEAD"
  );
  run("pnpm", "check:runners");
  for (const folder of [WORKER, SERVICE]) {
    // tsrs with Effect's diagnostics, and tsc beside it on CI, as pnpm typecheck runs them.
    run("node", "scripts/typecheck.ts", `workers/${folder}`);
    run("pnpm", "--filter", folder, "test");
    run("pnpm", "pack-worker", folder);
  }
  // The README generator lists the copies like any worker.
  run("pnpm", "readme");
  run("node", "scripts/readme.ts", "--check");
} catch (error) {
  failed = true;
  // A command that ran and failed has said why itself; one that never started, or an error thrown
  // here, has not.
  if (
    error instanceof Error &&
    !("status" in error && Number.isInteger(error.status))
  ) {
    console.error(`\n${error.message}`);
  }
} finally {
  if (indexDir !== undefined) {
    rmSync(indexDir, { force: true, recursive: true });
  }
  for (const folder of [WORKER, SERVICE]) {
    rmSync(path.join(root, "workers", folder), {
      force: true,
      recursive: true,
    });
  }
  execFileSync("git", ["checkout", "--", ...RESTORED], { cwd: root });
  execFileSync("pnpm", ["install", "--prefer-offline", "--reporter=silent"], {
    cwd: root,
    stdio: "inherit",
  });
}
if (failed) {
  console.error(
    `\ncheck:templates failed at: ${step}\nWhere its output names workers/${WORKER} or workers/${SERVICE}, fix the template (workers/greeter, workers/sample-service) or the scaffold (scripts/new-worker.ts, new-service.ts, scaffold.ts), not the copy.`
  );
  process.exit(1);
}
console.log(
  `\n${WORKER} and ${SERVICE}, fresh from the templates, pass every check.`
);
