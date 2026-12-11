// Pack a worker and hand it to the iii registry CLI against the engine in III_URL (read from .env
// by the pnpm script). A dry run unless `--publish` is given.
//   pnpm publish-worker greeter                   # dry run; the worker is already connected
//   pnpm publish-worker reader --start            # starts the packed bundle itself, then a dry run
//   pnpm publish-worker reader --publish --start  # the real thing; reads REGISTRY_API_KEY
// Only a worker whose package.json says "iii": { "publish": true } is published. One whose
// version is on the registry with these bytes is skipped; with other bytes, it fails: bump it.
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

import { contractsOf } from "./contracts-of.ts";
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
import { TEMPLATES } from "./templates.ts";

const [given, ...flags] = process.argv.slice(2);
const folder =
  given === undefined || given === ""
    ? stop(
        "usage: pnpm publish-worker <worker-folder> [--publish] [--start]",
        2
      )
    : given;
const engine = process.env.III_URL ?? "";
// Only the registry CLI gets the key: not pack-worker, not the worker started to be read.
const registryKey = process.env.REGISTRY_API_KEY;
Reflect.deleteProperty(process.env, "REGISTRY_API_KEY");
if (engine === "") {
  stop(
    "III_URL is not set: put the engine address in .env (see .env.example)",
    2
  );
}
const real = flags.includes("--publish");
const start = flags.includes("--start");

// --access arrived in registry-cli 0.10. Without it a new plain name is public anyway, but the
// flag says so, and an older CLI would publish without the checks 0.10 makes.
let cli = "";
try {
  cli = execFileSync("registry", ["--version"], { encoding: "utf-8" }).trim();
} catch {
  stop(
    "the registry CLI is not installed: curl -fsSL https://iii.dev/registry/install/registry-cli/latest.sh | sh"
  );
}
const release = /(?<major>\d+)\.(?<minor>\d+)\.\d+/u.exec(cli)?.groups;
if (Number(release?.major ?? 0) === 0 && Number(release?.minor ?? 0) < 10) {
  stop(`${cli} is too old: publishing needs registry-cli 0.10 or later`);
}

const worker = readWorker(folder);
if (real && TEMPLATES.includes(worker.name)) {
  stop(
    `${worker.name} is a template: dry-run it only, publishing would claim a public name for a test worker`,
    2
  );
}
if (real && !worker.publish) {
  stop(
    `${worker.name} is not opted into publishing: add "iii": { "publish": true } to workers/${folder}/package.json`,
    2
  );
}

const tarball = pack(folder);
const local = sha256(tarball);
// A worker that does not opt in may share its name with someone else's on the registry.
if (worker.publish) {
  const verdict = standing(
    local,
    await publishedSha256(worker.name, worker.version)
  );
  if (verdict === "bump") {
    stop(bumpMessage(worker));
  }
  if (verdict === "published") {
    // Dry-run when it was published; the registry may refuse a dry run of a version it has.
    console.log(
      `${worker.name} ${worker.version} is on the registry with these bytes`
    );
    process.exit(0);
  }
}

let running: Running | undefined;
if (start) {
  const prefix = `${worker.name}::`;
  const contracts = await contractsOf(worker.dir);
  running = await runBundle({
    engine,
    expected: contracts
      .map((contract) => contract.id)
      .filter((id) => id.startsWith(prefix)),
    name: worker.name,
    seconds: 60,
    tarball,
  }).catch((error: unknown) => stop(String(error)));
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
      env:
        registryKey === undefined
          ? process.env
          : { ...process.env, REGISTRY_API_KEY: registryKey },
      stdio: "inherit",
    }
  );
} catch {
  code = 1;
}
await running?.stop();

// The registry serves the bundle it was given, so its digest is now this one. If it is not, the
// registry changed the bytes, and every later check would ask for a version bump: say so now.
if (real && code === 0) {
  // It may take the registry a moment to serve what it just accepted: ask again for a minute.
  const settled = async (
    waits: readonly number[]
  ): Promise<string | undefined> => {
    const [wait = 0, ...rest] = waits;
    await sleep(wait * 1000);
    const digest = await publishedSha256(worker.name, worker.version).catch(
      (error: unknown) => `unreadable (${String(error)})`
    );
    return digest === local || rest.length === 0 ? digest : await settled(rest);
  };
  const published = await settled([0, 2, 5, 10, 20, 40]);
  if (published !== local) {
    stop(
      `${worker.name} ${worker.version} was published, but the registry reports sha256 ${published}, not ${local}`
    );
  }
  console.log(`${worker.name} ${worker.version} published, sha256 ${local}`);
}
process.exit(code);
