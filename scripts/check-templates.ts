// The proof that a new worker starts correct: scaffold one worker and one service from the
// templates, exactly as a thread would, and run every check on the untouched copies. If a
// template or a scaffold script drifts from the conventions, this fails before anyone copies it.
// The copies are removed afterwards, and the lockfile and README put back.
//   pnpm check:templates
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const WORKER = "probe-worker";
const SERVICE = "probe-service";
const LAYER = "probe-layer";
// What scaffolding and the checks write besides the two folders.
const RESTORED = ["pnpm-lock.yaml", "README.md"];

const run = (command: string, ...args: string[]) => {
  console.log(`\n$ ${[command, ...args].join(" ")}`);
  execFileSync(command, args, { cwd: root, stdio: "inherit" });
};

const dirty = execFileSync(
  "git",
  [
    "status",
    "--porcelain",
    "--",
    ...RESTORED,
    `workers/${WORKER}`,
    `workers/${SERVICE}`,
    `workers/${LAYER}`,
  ],
  { cwd: root, encoding: "utf-8" }
);
if (dirty.trim() !== "") {
  console.error(
    `check:templates writes ${RESTORED.join(", ")} and workers/${WORKER}, workers/${SERVICE}, workers/${LAYER}, and puts them back after; commit or set aside these changes first:\n${dirty}`
  );
  process.exit(2);
}

let failed = false;
try {
  run("pnpm", "new-worker", WORKER, "Probes that a new worker starts correct.");
  run("pnpm", "new-service", SERVICE, "Probe Service");
  run(
    "pnpm",
    "new-worker",
    LAYER,
    "Probes that a new layer starts correct.",
    "--layer"
  );
  run("pnpm", "check");
  run("pnpm", "check:public");
  run("pnpm", "check:worker");
  for (const folder of [WORKER, SERVICE, LAYER]) {
    run("pnpm", "--filter", folder, "typecheck");
    run("pnpm", "--filter", folder, "test");
    run("pnpm", "pack-worker", folder);
  }
  // The README generator lists the copies like any worker.
  run("pnpm", "readme");
  run("node", "scripts/readme.ts", "--check");
} catch {
  failed = true;
} finally {
  for (const folder of [WORKER, SERVICE, LAYER]) {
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
    "\nA fresh copy of a template is not green. Fix the template (workers/greeter, workers/sample-service) or the scaffold (scripts/new-worker.ts, new-service.ts, scaffold.ts), not the copy."
  );
  process.exit(1);
}
console.log(
  `\n${WORKER}, ${SERVICE} and ${LAYER}, fresh from the templates, pass every check.`
);
