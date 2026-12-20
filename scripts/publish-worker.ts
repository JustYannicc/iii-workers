// Pack a worker and hand it to the iii registry CLI against the engine in III_URL (read from .env
// by the pnpm script), this worktree's scratch engine. A dry run unless `--publish` is given.
//   pnpm publish-worker greeter              # dry run; the worker is already connected
//   pnpm publish-worker reader --start       # starts the packed bundle itself, then a dry run
//   pnpm publish-worker reader --publish --start   # CI's publish job on main only; reads REGISTRY_API_KEY
// Only a worker whose package.json records its proof (scripts/publish-proof.ts) is published. One
// whose version is on the registry with these bytes is skipped; with other bytes, it fails.
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

import { refusedMessage } from "./publish-proof.ts";
import {
  bumpMessage,
  pack,
  publishedSha256,
  readWorker,
  sha256,
  standing,
} from "./registry.ts";
import { runBundle } from "./run-bundle.ts";
import type { Running } from "./run-bundle.ts";
import { stop } from "./scaffold.ts";
import { exitUnlessScratch } from "./scratch-engine.ts";
import { isOwnId } from "./stock-workers.ts";
import { TEMPLATES } from "./templates.ts";
import { namedContracts } from "./worker-contracts.ts";

const [given, ...flags] = process.argv.slice(2);
const folder =
  given === undefined || given === ""
    ? stop(
        "usage: pnpm publish-worker <worker-folder> [--publish] [--start]",
        2
      )
    : given;
// The key is passed on to the registry CLI and no other child: not pack-worker, not the worker
// started to be read. That narrows it; it does not isolate it (docs/publishing.md, "The key").
const registryKey = process.env.REGISTRY_API_KEY;
Reflect.deleteProperty(process.env, "REGISTRY_API_KEY");
const real = flags.includes("--publish");
const start = flags.includes("--start");

exitUnlessScratch();
const engine = process.env.III_URL ?? "";

// --access arrived in registry-cli 0.10: without it a new plain name is public anyway, but the
// flag says so, and an older CLI would publish without the checks 0.10 makes.
let cli = "";
try {
  cli = execFileSync("registry", ["--version"], { encoding: "utf-8" }).trim();
} catch {
  stop(
    "the registry CLI is not installed: CI installs registry-cli 0.10.0 (.github/actions/registry-engine); on a Mac, curl -fsSL https://iii.dev/registry/install/registry-cli/latest.sh | sh"
  );
}
const release = /(?<major>\d+)\.(?<minor>\d+)\.\d+/u.exec(cli)?.groups;
if (Number(release?.major ?? 0) === 0 && Number(release?.minor ?? 0) < 10) {
  stop(`${cli} is too old: publishing needs registry-cli 0.10 or later`);
}

const worker = await readWorker(folder);
if (real) {
  if (TEMPLATES.includes(worker.name)) {
    stop(
      `${worker.name} is a template: dry-run it only, publishing would claim a public name for a test worker`
    );
  }
  // A guard against a slip by hand; the registry environment is the boundary.
  if (
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.GITHUB_REF !== "refs/heads/main"
  ) {
    stop(
      "publishing happens only in CI's publish job on main, through the registry environment; a dry run needs no --publish"
    );
  }
  if (worker.opt.kind === "off") {
    stop(
      refusedMessage(worker.name, folder, [
        `record the proof that it ran: "iii": { "publish": { "proven", "call", "trace" } } (docs/publishing.md)`,
      ])
    );
  }
  if (worker.opt.kind === "refused") {
    stop(refusedMessage(worker.name, folder, worker.opt.problems));
  }
  if (registryKey === undefined || registryKey === "") {
    stop("REGISTRY_API_KEY is not set: only the registry environment has it");
  }
}

const tarball = pack(folder);
const local = sha256(tarball);
// A worker that does not opt in may share its name with someone else's on the registry.
if (worker.opt.kind === "proof") {
  const published = await publishedSha256(worker.name, worker.version);
  const verdict = standing(local, published);
  if (verdict === "bump") {
    stop(bumpMessage(worker, published), 1);
  }
  if (verdict === "published") {
    // The registry may refuse a dry run of a version it has, and has nothing to learn from one.
    console.log(
      `${worker.name} ${worker.version} is on the registry with these bytes`
    );
    process.exit(0);
  }
}

let running: Running | undefined;
if (start) {
  // A worker that does not ask to be published has not had its contracts loaded yet.
  const contracts =
    worker.ids.length > 0 ? [] : await namedContracts(worker.dir);
  const ids =
    worker.ids.length > 0 ? worker.ids : contracts.map(({ spec }) => spec.id);
  const expected = ids.filter((id) => isOwnId(worker.name, id));
  try {
    running = await runBundle({
      engine,
      expected,
      name: worker.name,
      seconds: 60,
      tarball,
    });
  } catch (error) {
    stop(error instanceof Error ? error.message : String(error), 1);
  }
}

let code = 0;
try {
  execFileSync(
    "registry",
    [
      "publish",
      "--artifacts",
      tarball,
      "--skills",
      "./skills",
      "--access",
      "public",
      "--engine",
      engine,
      "--engine-wait",
      "30",
      ...(real ? [] : ["--dry-run"]),
    ],
    {
      cwd: worker.dir,
      env: real
        ? { ...process.env, REGISTRY_API_KEY: registryKey }
        : process.env,
      stdio: "inherit",
    }
  );
} catch {
  code = 1;
}
await running?.stop();

// The registry serves the bundle it was given, so its digest is now this one. If it is not, the
// registry changed the bytes, and every later check would ask for a version bump: say so now.
// It may take the registry a moment to serve what it just accepted: ask again for a minute.
const settled = async (
  waits: readonly number[]
): Promise<string | undefined> => {
  const [wait = 0, ...rest] = waits;
  await sleep(wait * 1000);
  let digest: string | undefined;
  try {
    digest = await publishedSha256(worker.name, worker.version);
  } catch (error) {
    digest = `unreadable (${error instanceof Error ? error.message : String(error)})`;
  }
  return digest === local || rest.length === 0 ? digest : await settled(rest);
};
if (real && code === 0) {
  const published = await settled([0, 2, 5, 10, 20, 25]);
  if (published !== local) {
    stop(
      `${worker.name} ${worker.version} was published, but the registry reports sha256 ${published ?? "nothing"}, not ${local}`,
      1
    );
  }
  console.log(`${worker.name} ${worker.version} published, sha256 ${local}`);
}
process.exit(code);
