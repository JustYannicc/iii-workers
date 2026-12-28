import { execFileSync, spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";

const options = (cwd: string) => ({
  cwd,
  maxBuffer: 256 * 1024 * 1024,
  stdio: ["ignore" as const, "pipe" as const, "pipe" as const],
  timeout: 120_000,
});

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, options(cwd));

const endOf = ({ status, signal }: SpawnSyncReturns<Buffer>) =>
  status === null
    ? `git was stopped by ${signal ?? "an unknown cause"}`
    : `git ended with exit code ${status}`;

const has = (cwd: string, commit: string) =>
  spawnSync("git", ["cat-file", "-e", `${commit}^{commit}`], options(cwd))
    .status === 0;

/**
 * Gets a commit into the checkout if it is missing. CI checks out one commit. The repository is
 * public, so the fetch needs no key. GitHub or the network can fail for a moment, so it tries twice.
 */
export const ensure = (cwd: string, commit: string, pauseMs = 5000) => {
  if (has(cwd, commit)) {
    return;
  }
  // Only where the history is cut already: a depth would cut it for every worktree.
  const shallow =
    git(cwd, "rev-parse", "--is-shallow-repository").toString().trim() ===
    "true";
  const fetch = () =>
    spawnSync(
      "git",
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-auto-maintenance",
        "--no-write-fetch-head",
        ...(shallow ? ["--depth=1"] : []),
        "origin",
        commit,
      ],
      options(cwd)
    );
  let result = fetch();
  if (result.status !== 0) {
    console.warn(
      `Fetching the previous release ${commit} failed: ${endOf(result)}. Trying once more.`
    );
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauseMs);
    result = fetch();
  }
  if (result.status !== 0) {
    throw new Error(
      `The previous release ${commit} (workers/pools/previous-release.json) is not in this checkout and could not be fetched in two tries: ${endOf(result)}. Nothing was checked: whether it still reads the stored data is unknown. Fetch it with "git fetch origin ${commit}" and run the test again.`,
      { cause: result.error ?? result.stderr.toString() }
    );
  }
};
