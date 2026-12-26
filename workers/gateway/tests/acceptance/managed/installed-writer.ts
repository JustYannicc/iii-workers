// The writer as an installed pool has it: the archive `pnpm pack-worker pools`
// makes, unpacked into the run folder. Its threads load the same one file.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const folder = "installed-pools";

export const installWriter = (repo: string, runDir: string) => {
  // The packer prints the archive's path on its last line.
  const archive = execFileSync(
    process.execPath,
    ["scripts/pack-worker.ts", "pools"],
    { cwd: repo, encoding: "utf-8", stdio: ["ignore", "pipe", "inherit"] }
  )
    .trim()
    .split("\n")
    .at(-1);
  if (archive === undefined || !archive.endsWith(".tar.gz")) {
    throw new Error("pack-worker named no archive for the writer");
  }
  const dir = path.join(runDir, folder);
  mkdirSync(dir, { mode: 0o700 });
  execFileSync("tar", ["-xzf", archive, "-C", dir]);
  const entry = path.join(dir, "dist/index.js");
  const sha256 = createHash("sha256").update(readFileSync(entry)).digest("hex");
  return { dir, entry, sha256 };
};

export const isInstalledEntry = (file: string | undefined) =>
  file !== undefined &&
  path.isAbsolute(file) &&
  file.endsWith(`/${folder}/dist/index.js`);

const shipped = /^const startPools = /gmu;

/**
 * The packed writer's source with one change: `startPools` goes through `onHost`
 * of the module at `host`. The file on disk stays as packed.
 */
export const withHost = (source: string, host: string) => {
  const found = source.match(shipped)?.length ?? 0;
  if (found !== 1) {
    throw new Error(`the packed writer defines startPools ${found} times`);
  }
  // A function declaration is hoisted: the entry calls it before this line.
  return `${source.replaceAll(shipped, "const shippedStartPools = ")}
import { onHost as __onHost } from ${JSON.stringify(host)};
function startPools(...args) { return __onHost(shippedStartPools)(...args); }
`;
};
