// Pack a worker and hand it to the iii registry CLI against the engine in III_URL (read from .env
// by the pnpm script). A dry run unless `--publish` is given.
//   pnpm publish-worker greeter           # dry run
//   pnpm publish-worker inbox --publish   # the real thing; reads REGISTRY_API_KEY
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { TEMPLATES } from "./templates.ts";

const [folder, ...flags] = process.argv.slice(2);
if (folder === undefined || folder === "") {
  console.error("usage: pnpm publish-worker <worker-folder> [--publish]");
  process.exit(2);
}
const engine = process.env.III_URL ?? "";
if (engine === "") {
  console.error(
    "III_URL is not set: give the address of the engine to publish through, such as III_URL=ws://127.0.0.1:<port> pnpm publish-worker <folder>"
  );
  process.exit(2);
}
const real = flags.includes("--publish");

const root = path.resolve(import.meta.dirname, "..");
const dir = path.join(root, "workers", folder);
// The bundle, with every check pack-worker makes.
const tarball = execFileSync(
  process.execPath,
  [path.join(root, "scripts/pack-worker.ts"), folder],
  { encoding: "utf-8", stdio: ["ignore", "pipe", "inherit"] }
).trim();
const manifest: unknown = JSON.parse(
  readFileSync(path.join(dir, "package.json"), "utf-8")
);
const name =
  typeof manifest === "object" && manifest !== null && "name" in manifest
    ? String(manifest.name)
    : "";
if (real && TEMPLATES.includes(name)) {
  console.error(
    `${name} is a template: dry-run it only, publishing would claim a public name for a test worker`
  );
  process.exit(2);
}

try {
  execFileSync(
    "registry",
    [
      "publish",
      "--artifacts",
      tarball,
      "--skills",
      "./skills",
      "--engine",
      engine,
      "--engine-wait",
      "20",
      ...(real ? [] : ["--dry-run"]),
    ],
    { cwd: dir, stdio: "inherit" }
  );
} catch (error) {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  ) {
    console.error(
      "the registry CLI is not installed: curl -fsSL https://iii.dev/registry/install/registry-cli/latest.sh | sh"
    );
  }
  process.exit(1);
}
