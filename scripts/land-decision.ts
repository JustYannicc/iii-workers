// What `pnpm land` decides from what it found: GitHub's checks on the head, main's newest CI run,
// and the head rebased onto main's tip with the cross-package gates run on it. Pure, so each
// refusal has a test (land.test.ts); land.ts gathers the facts and merges.
import { Schema } from "effect";

/** One check on the pull request's head, as GitHub reports a check run or a commit status. */
const CheckSchema = Schema.Struct({
  /** When a check run completed; absent while it runs. */
  completedAt: Schema.optional(Schema.String),
  /** A check run's conclusion (`SUCCESS`, `FAILURE`, `SKIPPED`, …), once completed. */
  conclusion: Schema.optional(Schema.String),
  /** A commit status's context. */
  context: Schema.optional(Schema.String),
  /** A check run's name. */
  name: Schema.optional(Schema.String),
  /** A commit status's state (`SUCCESS`, `PENDING`, `FAILURE`, `ERROR`). */
  state: Schema.optional(Schema.String),
  /** When a check run or a commit status started. */
  startedAt: Schema.optional(Schema.String),
  /** A check run's status (`COMPLETED`, `IN_PROGRESS`, …); absent for a commit status. */
  status: Schema.optional(Schema.String),
});
export type Check = typeof CheckSchema.Type;

const MainRunSchema = Schema.Struct({
  conclusion: Schema.String,
  databaseId: Schema.Int,
  headSha: Schema.String,
  status: Schema.String,
});
export type MainRun = typeof MainRunSchema.Type;

const PullRequestSchema = Schema.Struct({
  /** The branch it merges into; absent when not asked for. */
  baseRefName: Schema.optional(Schema.String),
  headRefOid: Schema.String,
  isDraft: Schema.Boolean,
  state: Schema.String,
  statusCheckRollup: Schema.Array(CheckSchema),
});

export const decodePullRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(PullRequestSchema)
);
export const decodeRuns = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(MainRunSchema))
);

/** The head rebased onto main's tip, and the cross-package gates run on the result. */
export type MergedTree =
  | { readonly kind: "passed" }
  | { readonly kind: "conflict"; readonly files: readonly string[] }
  | { readonly kind: "failed"; readonly gates: readonly string[] };

export interface Facts {
  readonly isDraft: boolean;
  readonly checks: readonly Check[];
  /** The tip of `origin/main`. */
  readonly mainTip: string;
  readonly merged: MergedTree;
  /** The newest run of the CI workflow on main, if there is one. */
  readonly mainRun: MainRun | undefined;
  /**
   * The files that differ between that run's commit and main's tip. CI's readme job commits the
   * regenerated README.md with the workflow's own token, which starts no run, so main's tip is often
   * a commit no run is for.
   */
  readonly changedSinceRun: readonly string[];
  /** The red run on main that this pull request says it fixes (`--onto-red`). */
  readonly ontoRed: number | undefined;
  /** Minutes since main's tip was committed. */
  readonly tipAgeMinutes: number;
}

/**
 * How long main's tip may go without a CI run before that is no longer CI starting late: GitHub
 * starts none for some pushes (a merge it carried out but answered with an error, a push made with
 * a workflow's own token).
 */
export const NO_RUN_AFTER_MINUTES = 10;

/** What starts a CI run on main's tip when GitHub started none: an empty commit, pushed as itself. */
export const START_A_RUN =
  'git fetch origin main && git switch --detach origin/main && git commit --allow-empty -m "ci: run the checks on main\'s tip" && git push origin HEAD:main';

export type Decision =
  | { readonly land: true; readonly ontoRed: number | undefined }
  | { readonly land: false; readonly reasons: readonly string[] };

// A job a pull request skips by design (one that only runs on main) neither passes nor fails: the
// final `check` job is what fails when a job it needs was skipped.
const PASSED = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);
// What may change on main after its newest run without a run of its own.
const GENERATED_ON_MAIN = new Set(["README.md"]);

export const nameOf = (check: Check): string =>
  check.name ?? check.context ?? "a check";

export const outcomeOf = (check: Check): "passed" | "pending" | "failed" => {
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

export const short = (sha: string): string => sha.slice(0, 8);

// A run still going is newer than any that finished: it is a re-run, or the run for an edit.
const STILL_RUNNING = "~";

const newestFirst = (check: Check): string =>
  check.completedAt ??
  (check.status === "COMPLETED" ? (check.startedAt ?? "") : STILL_RUNNING);

/**
 * The newest run of each check on the head. A check can run several times on one head (a re-run, a
 * run for an edited description), and only the newest says what the head is now: an older failure
 * does not refuse, and a newer failure after an older success does.
 */
// A job whose matrix was never expanded, because the run was cancelled before the job that plans
// it finished, is named with the expression itself (`test (${{ matrix.shard }})`). No later run
// reports that name again, so it says nothing about the head.
const UNEXPANDED = /\$\{\{/u;

export const newestPerCheck = (checks: readonly Check[]): readonly Check[] => {
  const newest = new Map<string, Check>();
  for (const check of checks.filter((each) => !UNEXPANDED.test(nameOf(each)))) {
    const seen = newest.get(nameOf(check));
    if (seen === undefined || newestFirst(check) > newestFirst(seen)) {
      newest.set(nameOf(check), check);
    }
  }
  return [...newest.values()];
};

const checkReasons = (all: readonly Check[]): string[] => {
  const checks = newestPerCheck(all);
  if (checks.length === 0) {
    return ["no check has reported on its head yet: wait for CI"];
  }
  const reasons: string[] = [];
  const pending = checks.filter((check) => outcomeOf(check) === "pending");
  const failed = checks.filter((check) => outcomeOf(check) === "failed");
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
  return reasons;
};

const mergedReasons = (facts: Facts): string[] => {
  const tip = short(facts.mainTip);
  if (facts.merged.kind === "conflict") {
    return [
      `it does not rebase onto main's tip ${tip} cleanly (${facts.merged.files.join(", ")}): rebase on main, resolve, and push`,
    ];
  }
  if (facts.merged.kind === "failed") {
    return [
      `rebased onto main's tip ${tip}, it fails ${facts.merged.gates.join(", ")}: rebase on main, fix, and push`,
    ];
  }
  return [];
};

const mainReasons = (facts: Facts): string[] => {
  const latest = facts.mainRun;
  if (latest === undefined) {
    return ["main has no CI run: wait for one"];
  }
  const stale =
    latest.headSha !== facts.mainTip &&
    !facts.changedSinceRun.every((file) => GENERATED_ON_MAIN.has(file));
  if (stale && facts.tipAgeMinutes >= NO_RUN_AFTER_MINUTES) {
    return [
      `main's tip ${short(facts.mainTip)} has had no CI run for ${Math.floor(facts.tipAgeMinutes)} minutes, so GitHub started none for it: start one with ${START_A_RUN}, then run pnpm land again once it has passed`,
    ];
  }
  if (stale) {
    return [
      `main's tip ${short(facts.mainTip)} has no CI run yet (the newest is for ${short(latest.headSha)}, and more than the generated README changed since): wait for it`,
    ];
  }
  if (latest.status !== "completed") {
    return [
      `main's CI run for ${short(latest.headSha)} is still running: wait for it`,
    ];
  }
  const red = latest.conclusion !== "success";
  if (
    facts.ontoRed !== undefined &&
    (!red || facts.ontoRed !== latest.databaseId)
  ) {
    return [
      `--onto-red names run ${facts.ontoRed}, but main's newest run is ${latest.databaseId} and ended ${latest.conclusion}: name main's red run, or leave the flag out`,
    ];
  }
  if (red && facts.ontoRed === undefined) {
    return [
      `main's CI run ${latest.databaseId} for ${short(latest.headSha)} ended ${latest.conclusion}: main is red; a pull request that fixes it lands with --onto-red ${latest.databaseId}`,
    ];
  }
  return [];
};

/** Whether a pull request may land, and every reason it may not. */
export const decide = (facts: Facts): Decision => {
  const reasons = [
    ...(facts.isDraft ? ["it is a draft: mark it ready for review"] : []),
    ...mergedReasons(facts),
    ...checkReasons(facts.checks),
    ...mainReasons(facts),
  ];
  return reasons.length === 0
    ? { land: true, ontoRed: facts.ontoRed }
    : { land: false, reasons };
};
