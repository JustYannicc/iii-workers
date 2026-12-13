// Moves the pin to another commit of the fork: copies PATHS from that commit, unchanged, into
// upstream/, writes each file's git blob id into pin.json, then installs, builds and runs the
// adapter's tests and this package's.
//   pnpm ui-sdk-effect:pin <sha> [--repository <git url>]
// The commit is fetched by its full sha, never by a branch; git checks that what arrives is that
// commit. Nothing fetched runs: the files are read out with `git archive`, with no checkout.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  PATHS,
  packageDir,
  pinFile,
  readPin,
  upstreamDir,
} from "./vendored.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { repository: { type: "string" } },
});
const [commit] = positionals;
if (commit === undefined || !/^[0-9a-f]{40}$/u.test(commit)) {
  console.error(
    "Usage: pnpm ui-sdk-effect:pin <full 40-character commit sha> [--repository <git url>]"
  );
  process.exit(2);
}
const repository = values.repository ?? readPin().repository;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    maxBuffer: 2 ** 30,
  });

const scratch = mkdtempSync(path.join(tmpdir(), "ui-sdk-effect-pin-"));
try {
  git(scratch, "init", "--quiet", "--bare");
  git(scratch, "fetch", "--quiet", "--depth", "1", repository, commit);
  const fetched = git(scratch, "rev-parse", "FETCH_HEAD^{commit}")
    .toString()
    .trim();
  if (fetched !== commit) {
    throw new Error(`${repository} answered ${fetched} for ${commit}`);
  }

  const files: Record<string, string> = {};
  for (const line of git(
    scratch,
    "ls-tree",
    "-r",
    "--full-tree",
    commit,
    "--",
    ...PATHS
  )
    .toString()
    .trim()
    .split("\n")) {
    const [meta = "", file = ""] = line.split("\t");
    const [mode, type, id = ""] = meta.split(" ");
    if (mode !== "100644" || type !== "blob") {
      throw new Error(
        `${file} is a ${type} with mode ${mode}; only plain files are copied`
      );
    }
    files[file] = id;
  }
  for (const wanted of PATHS) {
    if (
      !Object.keys(files).some(
        (file) => file === wanted || file.startsWith(`${wanted}/`)
      )
    ) {
      throw new Error(`${wanted} is not in ${commit}`);
    }
  }

  rmSync(upstreamDir, { force: true, recursive: true });
  mkdirSync(upstreamDir);
  const archive = git(
    scratch,
    "archive",
    "--format=tar",
    commit,
    "--",
    ...PATHS
  );
  execFileSync("tar", ["-x", "-f", "-", "-C", upstreamDir], { input: archive });

  writeFileSync(
    pinFile,
    `${JSON.stringify(
      {
        repository,
        commit,
        files: Object.fromEntries(
          Object.entries(files).toSorted(([a], [b]) => a.localeCompare(b))
        ),
      },
      null,
      2
    )}\n`
  );
  console.log(
    `upstream/ is ${repository} at ${commit}: ${Object.keys(files).length} files.`
  );
} finally {
  rmSync(scratch, { force: true, recursive: true });
}

for (const step of [["install"], ["build"], ["test"]]) {
  execFileSync("pnpm", step, { cwd: packageDir, stdio: "inherit" });
}
