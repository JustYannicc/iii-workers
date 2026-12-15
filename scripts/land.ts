// Merge a pull request only when what lands is what was checked. Main moves often, so the head need
// not contain main's tip: `pnpm land` rebases the head onto the current tip itself, in a throwaway
// worktree, and runs there the gates that hold the rules across packages (check:worker,
// check:imports, the on-behalf baseline, typecheck); a head that already contains main's tip skips
// both, since its pull request's CI ran those gates on the same tree. It also needs every check on the exact head
// green, main's newest CI run green, and the pull request not a draft. Then it merges with GitHub's
// rebase, pinned to that head.
//   pnpm land <number>
//   pnpm land <number> --onto-red <run id>   a pull request that fixes a red main, naming the red run
// Nothing skips a refusal: the refusal says what to do instead.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  decide,
  decodePullRequest,
  decodeRuns,
  short,
  START_A_RUN,
} from "./land-decision.ts";
import type { MergedTree } from "./land-decision.ts";

const run = (command: string, args: readonly string[], cwd?: string): string =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const succeeds = (
  command: string,
  args: readonly string[],
  cwd: string
): boolean => {
  try {
    run(command, args, cwd);
    return true;
  } catch {
    return false;
  }
};

/** The gates where rules across packages live, and that take a couple of minutes together. */
const GATES: readonly (readonly [string, string, readonly string[]])[] = [
  ["check:worker", "pnpm", ["check:worker"]],
  ["check:imports", "pnpm", ["check:imports"]],
  [
    "the on-behalf baseline",
    "node",
    ["scripts/on-behalf-baseline.ts", "--since", "origin/main"],
  ],
  [
    "the request-path list",
    "node",
    ["scripts/request-paths-pending.ts", "--since", "origin/main"],
  ],
  [
    "the list of swallowed failures in loops",
    "node",
    ["scripts/swallowed-loops.ts", "--since", "origin/main"],
  ],
  ["typecheck", "pnpm", ["typecheck"]],
];

/** Rebase the head onto main's tip in a throwaway worktree and run the gates on what results. */
const proveMerge = (head: string): MergedTree => {
  const folder = mkdtempSync(path.join(tmpdir(), "land-"));
  // No hooks: the rebase only builds the tree that would land.
  const git = (args: readonly string[]): string =>
    run("git", ["-c", "core.hooksPath=/dev/null", ...args], folder);
  try {
    run("git", ["worktree", "add", "--quiet", "--detach", folder, head]);
    try {
      git(["rebase", "--quiet", "origin/main"]);
    } catch {
      const files = git(["diff", "--name-only", "--diff-filter=U"])
        .split("\n")
        .filter((file) => file !== "");
      git(["rebase", "--abort"]);
      return { files, kind: "conflict" };
    }
    run("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], folder);
    const gates = GATES.flatMap(([name, command, args]) =>
      succeeds(command, args, folder) ? [] : [name]
    );
    return gates.length === 0 ? { kind: "passed" } : { gates, kind: "failed" };
  } finally {
    succeeds("git", ["worktree", "remove", "--force", folder], process.cwd());
    rmSync(folder, { force: true, recursive: true });
  }
};

/** Whether every commit of the head already has an equivalent on main, as after a rebase merge. */
const landedAnyway = (head: string): boolean => {
  try {
    run("git", [
      "fetch",
      "--quiet",
      "origin",
      "+refs/heads/main:refs/remotes/origin/main",
    ]);
    const marks = run("git", ["cherry", "origin/main", head])
      .split("\n")
      .filter((line) => line !== "");
    return marks.length > 0 && marks.every((line) => line.startsWith("-"));
  } catch {
    return false;
  }
};

const USAGE =
  "Usage: pnpm land <pull request number> [--onto-red <run id of main's red run>]";

interface Arguments {
  readonly number: string;
  readonly ontoRed: number | undefined;
}

const argumentsOf = (argv: readonly string[]): Arguments | undefined => {
  const [number, flag, red] = argv;
  if (number === undefined || !/^\d+$/u.test(number)) {
    return undefined;
  }
  if (flag === undefined) {
    return { number, ontoRed: undefined };
  }
  return flag === "--onto-red" && red !== undefined && /^\d+$/u.test(red)
    ? { number, ontoRed: Number(red) }
    : undefined;
};

const filesBetween = (from: string, to: string): readonly string[] =>
  run("git", ["diff", "--name-only", from, to])
    .split("\n")
    .filter((file) => file !== "");

const main = (argv: readonly string[]): void => {
  const given = argumentsOf(argv);
  if (given === undefined) {
    console.error(USAGE);
    process.exit(2);
  }
  const { number, ontoRed } = given;
  const pull = decodePullRequest(
    run("gh", [
      "pr",
      "view",
      number,
      "--json",
      "headRefOid,isDraft,state,statusCheckRollup",
    ])
  );
  if (pull.state !== "OPEN") {
    console.error(`#${number} is ${pull.state.toLowerCase()}, not open.`);
    process.exit(1);
  }
  // The exact head that was read, and main as it is now. The merge below is pinned to that head, so
  // a push after this point makes it refuse rather than land something unchecked.
  run("git", [
    "fetch",
    "--quiet",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
    pull.headRefOid,
  ]);
  const mainTip = run("git", ["rev-parse", "origin/main"]);
  const [mainRun] = decodeRuns(
    run("gh", [
      "run",
      "list",
      "--branch",
      "main",
      "--event",
      "push",
      "--workflow",
      "CI",
      "--limit",
      "1",
      "--json",
      "databaseId,headSha,status,conclusion",
    ])
  );
  // A head that already contains main's tip needs no rebase, and its pull request's CI ran these
  // same gates (the static job) on this same tree: the checks on the exact head, required below,
  // are the proof, so they do not run again here.
  const onTip = succeeds(
    "git",
    ["merge-base", "--is-ancestor", mainTip, pull.headRefOid],
    process.cwd()
  );
  console.error(
    onTip
      ? `#${number}'s head contains main's tip ${short(mainTip)}: its own CI is the proof, no gates run here`
      : `Rebasing #${number} onto main's tip ${short(mainTip)} and running its gates…`
  );
  const decision = decide({
    changedSinceRun:
      mainRun === undefined || mainRun.headSha === mainTip
        ? []
        : filesBetween(mainRun.headSha, mainTip),
    checks: pull.statusCheckRollup,
    isDraft: pull.isDraft,
    mainRun,
    mainTip,
    merged: onTip ? { kind: "passed" } : proveMerge(pull.headRefOid),
    ontoRed,
    tipAgeMinutes:
      (Date.now() / 1000 -
        Number(run("git", ["show", "-s", "--format=%ct", mainTip]))) /
      60,
  });
  if (!decision.land) {
    console.error(`#${number} does not land:`);
    for (const reason of decision.reasons) {
      console.error(`- ${reason}`);
    }
    process.exit(1);
  }
  if (decision.ontoRed !== undefined) {
    console.log(`Landing onto a red main: it fixes run ${decision.ontoRed}.`);
  }
  try {
    run("gh", [
      "pr",
      "merge",
      number,
      "--rebase",
      "--match-head-commit",
      pull.headRefOid,
    ]);
  } catch (error) {
    // Another merge can land between the proof and this one; GitHub then refuses with "Base branch
    // was modified". Running again proves the merge on the new tip.
    const said = error instanceof Error ? error.message : String(error);
    // GitHub can carry the merge out and still answer with an error. Its commits are then on main,
    // the pull request is left open, and no push event starts CI on main's tip.
    if (landedAnyway(pull.headRefOid)) {
      console.error(
        `#${number}'s commits reached main although GitHub answered with an error, so it records no merge and starts no CI run. Close the pull request with a note of where it landed, and start a run on main: ${START_A_RUN}`
      );
      process.exit(1);
    }
    console.error(
      /base branch was modified/iu.test(said)
        ? `#${number} did not land: main moved while it merged. Run pnpm land ${number} again.`
        : `#${number} did not land: ${said}`
    );
    process.exit(1);
  }
  const merged = run("gh", [
    "pr",
    "view",
    number,
    "--json",
    "mergeCommit",
    "--jq",
    ".mergeCommit.oid",
  ]);
  console.log(`#${number} landed at ${short(pull.headRefOid)} as ${merged}`);
};

if (import.meta.main) {
  main(process.argv.slice(2));
}
