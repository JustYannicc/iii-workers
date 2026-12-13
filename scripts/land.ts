// Merge a pull request only when what was checked is what lands: its head contains the current tip
// of main, every check on that exact head passed, main's own newest CI run passed on main's tip, and
// it is not a draft. Then it rebases it onto main with GitHub's merge, pinned to that head.
//   pnpm land <number>
// No flag skips a refusal: the refusal says what to do instead.
import { execFileSync } from "node:child_process";

import { Schema } from "effect";

/** One check on the pull request's head, as GitHub reports a check run or a commit status. */
const CheckSchema = Schema.Struct({
  /** A check run's conclusion (`SUCCESS`, `FAILURE`, `SKIPPED`, …), once completed. */
  conclusion: Schema.optional(Schema.String),
  /** A check run's name, or a commit status's context. */
  context: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  /** A commit status's state (`SUCCESS`, `PENDING`, `FAILURE`, `ERROR`). */
  state: Schema.optional(Schema.String),
  /** A check run's status (`COMPLETED`, `IN_PROGRESS`, …); absent for a commit status. */
  status: Schema.optional(Schema.String),
});
export type Check = typeof CheckSchema.Type;

const MainRunSchema = Schema.Struct({
  conclusion: Schema.String,
  headSha: Schema.String,
  status: Schema.String,
});
export type MainRun = typeof MainRunSchema.Type;

const PullRequestSchema = Schema.Struct({
  headRefOid: Schema.String,
  isDraft: Schema.Boolean,
  state: Schema.String,
  statusCheckRollup: Schema.Array(CheckSchema),
});

const decodePullRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(PullRequestSchema)
);
const decodeRuns = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(MainRunSchema))
);

export interface Facts {
  readonly isDraft: boolean;
  /** Whether the pull request's head has the current tip of `origin/main` in its history. */
  readonly headContainsMain: boolean;
  readonly checks: readonly Check[];
  /** The tip of `origin/main`. */
  readonly mainTip: string;
  /** The newest run of the CI workflow on main, if there is one. */
  readonly mainRun: MainRun | undefined;
  /**
   * The files that differ between that run's commit and main's tip, when they are not the same
   * commit. CI's readme job commits the regenerated README.md with the workflow's own token, which
   * starts no run, so main's tip is often a commit no run is for.
   */
  readonly changedSinceRun: readonly string[];
}

// What may change on main after its newest run without a run of its own: the README the readme job
// regenerates from the workers' manifests.
const GENERATED_ON_MAIN = new Set(["README.md"]);

export type Decision =
  | { readonly land: true }
  | { readonly land: false; readonly reasons: readonly string[] };

// A job that a pull request skips by design (one that only runs on main) neither passes nor fails:
// the final `check` job is what fails when a job it needs was skipped.
const PASSED = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);

const nameOf = (check: Check): string =>
  check.name ?? check.context ?? "a check";

const outcomeOf = (check: Check): "passed" | "pending" | "failed" => {
  if (check.state !== undefined) {
    if (check.state === "SUCCESS") {
      return "passed";
    }
    return check.state === "PENDING" || check.state === "EXPECTED"
      ? "pending"
      : "failed";
  }
  if (check.status !== "COMPLETED") {
    return "pending";
  }
  return PASSED.has(check.conclusion ?? "") ? "passed" : "failed";
};

/** Whether a pull request may land, and every reason it may not. */
export const decide = (facts: Facts): Decision => {
  const reasons: string[] = [];
  if (facts.isDraft) {
    reasons.push("it is a draft: mark it ready for review");
  }
  if (!facts.headContainsMain) {
    reasons.push(
      `its head does not contain main's tip ${facts.mainTip.slice(0, 8)}: rebase on main and push`
    );
  }
  if (facts.checks.length === 0) {
    reasons.push("no check has reported on its head yet: wait for CI");
  }
  const pending = facts.checks.filter(
    (check) => outcomeOf(check) === "pending"
  );
  const failed = facts.checks.filter((check) => outcomeOf(check) === "failed");
  if (pending.length > 0) {
    reasons.push(
      `checks still running on its head: ${pending.map(nameOf).join(", ")}`
    );
  }
  if (failed.length > 0) {
    reasons.push(
      `checks that did not pass on its head: ${failed.map(nameOf).join(", ")}`
    );
  }
  const run = facts.mainRun;
  if (run === undefined) {
    reasons.push("main has no CI run: wait for one");
  } else if (
    run.headSha !== facts.mainTip &&
    !facts.changedSinceRun.every((file) => GENERATED_ON_MAIN.has(file))
  ) {
    reasons.push(
      `main's tip ${facts.mainTip.slice(0, 8)} has no CI run yet (the newest is for ${run.headSha.slice(0, 8)}, and more than the generated README changed since): wait for it`
    );
  } else if (run.status !== "completed") {
    reasons.push(
      `main's CI run for ${run.headSha.slice(0, 8)} is still running: wait for it`
    );
  } else if (run.conclusion !== "success") {
    reasons.push(
      `main's CI run for ${run.headSha.slice(0, 8)} ended ${run.conclusion}: main is red, fix main first`
    );
  }
  return reasons.length === 0 ? { land: true } : { land: false, reasons };
};

const run = (command: string, args: readonly string[]): string =>
  execFileSync(command, args, { encoding: "utf-8" }).trim();

const main = (number: string | undefined): void => {
  if (number === undefined || !/^\d+$/u.test(number)) {
    console.error("Usage: pnpm land <pull request number>");
    process.exit(2);
  }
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
  // The exact head that was read, and main as it is now; the merge below is pinned to that head, so
  // a push after this point makes it refuse rather than land something unchecked.
  run("git", [
    "fetch",
    "--quiet",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
    pull.headRefOid,
  ]);
  const mainTip = run("git", ["rev-parse", "origin/main"]);
  let headContainsMain = true;
  try {
    run("git", ["merge-base", "--is-ancestor", mainTip, pull.headRefOid]);
  } catch {
    headContainsMain = false;
  }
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
      "headSha,status,conclusion",
    ])
  );
  const changedSinceRun =
    mainRun === undefined || mainRun.headSha === mainTip
      ? []
      : run("git", ["diff", "--name-only", mainRun.headSha, mainTip])
          .split("\n")
          .filter((file) => file !== "");
  const decision = decide({
    changedSinceRun,
    checks: pull.statusCheckRollup,
    headContainsMain,
    isDraft: pull.isDraft,
    mainRun,
    mainTip,
  });
  if (!decision.land) {
    console.error(`#${number} does not land:`);
    for (const reason of decision.reasons) {
      console.error(`- ${reason}`);
    }
    process.exit(1);
  }
  run("gh", [
    "pr",
    "merge",
    number,
    "--rebase",
    "--match-head-commit",
    pull.headRefOid,
  ]);
  const merged = run("gh", [
    "pr",
    "view",
    number,
    "--json",
    "mergeCommit",
    "--jq",
    ".mergeCommit.oid",
  ]);
  console.log(
    `#${number} landed at ${pull.headRefOid.slice(0, 8)} as ${merged}`
  );
};

if (import.meta.main) {
  main(process.argv[2]);
}
