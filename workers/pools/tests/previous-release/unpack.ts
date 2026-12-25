// The previous release's source, beside this one. Its packages find each other in the unpacked
// tree. Third-party packages come from this checkout's install, so old code runs on today's
// Effect and SQL driver. A release that no longer starts on them fails here, and that is right:
// the test can then say nothing about it.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";

import { baseline } from "./baseline.ts";

export const root = path.resolve(import.meta.dirname, "../../../..");

// Every package whose code opens a pool's stored data, and what those import.
const folders = [
  "workers/access",
  "workers/events",
  "workers/gateway",
  "workers/ledger",
  "workers/pools",
  "workers/watch",
  "packages/health-contract",
  "packages/iii-effect",
  "packages/iii-effect-adapters",
  "packages/managed-contract",
  "packages/pool-restore",
  "packages/pool-routing",
  "packages/pools-tools",
  "packages/service-logos",
  "packages/unix-peer",
] as const;

const manifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      dependencies: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.String)
      ),
    })
  )
);
const manifestOf = (folder: string) =>
  manifest(readFileSync(path.join(folder, "package.json"), "utf-8"));

const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });

// CI checks out one commit. The repository is public, so the fetch needs no key.
const ensure = (commit: string) => {
  try {
    git("cat-file", "-e", `${commit}^{commit}`);
  } catch {
    try {
      // Only where the history is cut already: a depth would cut it for every worktree.
      const shallow =
        git("rev-parse", "--is-shallow-repository").toString().trim() ===
        "true";
      git(
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-auto-maintenance",
        "--no-write-fetch-head",
        ...(shallow ? ["--depth=1"] : []),
        "origin",
        commit
      );
    } catch (error) {
      throw new Error(
        `The previous release ${commit} (workers/pools/previous-release.json) is not in this checkout and could not be fetched. Nothing was checked: whether it still reads the stored data is unknown. Fetch it with "git fetch origin ${commit}" and run the test again.`,
        { cause: error }
      );
    }
  }
};

const link = (tree: string, homes: ReadonlyMap<string, string>) => {
  for (const folder of folders) {
    const here = path.join(tree, folder);
    if (!existsSync(here)) {
      continue;
    }
    for (const [name, version] of Object.entries(
      manifestOf(here).dependencies ?? {}
    )) {
      const inTree = homes.get(name);
      const installed = path.join(root, folder, "node_modules", name);
      const target = version.startsWith("workspace:") ? inTree : installed;
      if (target === undefined || !existsSync(target)) {
        throw new Error(
          `The previous release's ${folder} needs ${name}, which ${version.startsWith("workspace:") ? "tests/previous-release/unpack.ts does not unpack" : "this checkout no longer installs there"}.`
        );
      }
      const entry = path.join(here, "node_modules", name);
      mkdirSync(path.dirname(entry), { recursive: true });
      symlinkSync(realpathSync(target), entry, "dir");
    }
  }
};

/** Unpacks a release's source and links its packages. `remove` deletes it. */
export const unpack = (commit = baseline.commit) => {
  ensure(commit);
  const tree = realpathSync(
    mkdtempSync(path.join(tmpdir(), "previous-release-"))
  );
  const remove = () => {
    rmSync(tree, { recursive: true, force: true });
  };
  try {
    const input = git("archive", commit, ...folders);
    execFileSync("tar", ["-xf", "-", "-C", tree], { input });
    link(
      tree,
      new Map(
        folders.map((folder) => {
          const home = path.join(tree, folder);
          return [manifestOf(home).name, home];
        })
      )
    );
  } catch (error) {
    remove();
    throw error;
  }
  return { tree, remove };
};
