// What the lander (.github/workflows/land.yml, scripts/lander.ts) decides from what it found: which
// queued pull requests make the next train, whether each is ready, what CI said about each prefix of
// the train, and what to do with each pull request once it has. Pure, so each answer has a test
// (lander.test.ts).
import type { Check } from "./land-decision.ts";
import { nameOf, newestPerCheck, outcomeOf, short } from "./land-decision.ts";

/** The label that lists a pull request in the queue. */
export const LABEL = "land";

/**
 * The comment that queues a pull request at one exact head. Only one from someone who can write to
 * the repository counts, and only while it names the head: a push after it takes the pull request
 * out of the queue, so nobody's later commits land on an earlier approval.
 */
export const queueComment = (head: string): string =>
  `Queued to land at ${head}.`;

const QUEUE_COMMENT = /^Queued to land at (?<head>[0-9a-f]{40})\.$/u;

/** The head a comment queues, if it is a queue comment. */
export const queuedHead = (body: string): string | undefined =>
  QUEUE_COMMENT.exec(body.trim())?.groups?.head;

/** How many queued pull requests one run proves together, each prefix of them in parallel. */
export const TRAIN_SIZE = 3;

/** Where every branch the lander pushes lives; a run clears what an earlier one left behind. */
export const QUEUE_BRANCHES = "land-queue/";

/**
 * The branch a prefix of a run's train is pushed to (1-based: prefix 2 is the first two pull
 * requests stacked onto main), so CI can check that exact commit out.
 */
export const trainBranch = (runId: string, prefix: number): string =>
  `${QUEUE_BRANCHES}train-${runId}-${prefix}`;

/**
 * The name the proof's matrix gives a prefix's jobs (`name:` of the `prove` job in land.yml): GitHub
 * names each job of the called ci.yml `<this> / <its job>`, so `prefix-2 / check`.
 */
export const prefixLabel = (prefix: number): string => `prefix-${prefix}`;

/**
 * The train: the queue walked in order, each pull request offered to `join` with those already
 * taken, until `size` have joined. `join` answers what joined, or undefined for one left out
 * (waiting, bounced, not rebasing onto the rest); nothing after the train is full is read at all.
 */
export const takeTrain = <T, R>(
  ordered: readonly T[],
  join: (each: T, taken: readonly R[]) => R | undefined,
  size: number = TRAIN_SIZE
): R[] => {
  const taken: R[] = [];
  for (const each of ordered) {
    if (taken.length >= size) {
      break;
    }
    const joined = join(each, taken);
    if (joined !== undefined) {
      taken.push(joined);
    }
  }
  return taken;
};

/** Repository roles that may queue a pull request: those that can push to it anyway. */
const WRITERS = new Set(["admin", "maintain", "write"]);

export const canWrite = (permission: string): boolean =>
  WRITERS.has(permission);

/**
 * A name from GitHub (a check, a file, a login) as it goes into a comment: in code quotes, with
 * nothing that could close them, mention someone or start a new line.
 */
export const quoted = (text: string): string =>
  `\`${text.replaceAll(/[`@\r\n]/gu, "").slice(0, 200)}\``;

export interface Queued {
  readonly number: number;
  /** When the queue comment was written (ISO 8601). */
  readonly queuedAt: string;
}

/** Oldest queue comment first, so pull requests land in the order they were queued. */
export const queueOrder = <T extends Queued>(queued: readonly T[]): T[] =>
  queued.toSorted(
    (left, right) =>
      left.queuedAt.localeCompare(right.queuedAt) || left.number - right.number
  );

export type Readiness =
  | { readonly kind: "ready" }
  | { readonly kind: "wait"; readonly reason: string }
  | { readonly kind: "bounce"; readonly reason: string };

export interface Candidate {
  readonly isDraft: boolean;
  readonly checks: readonly Check[];
  /** The pull request's head now. */
  readonly head: string;
  /**
   * The newest queue comment from someone who can write, if any: the head it names and who wrote
   * it. `unknown` when GitHub could not say who may write.
   */
  readonly queued:
    | { readonly kind: "by-writer"; readonly head: string; readonly by: string }
    | {
        readonly kind: "none";
        /** The label went on minutes ago: its queue comment may still be on its way. */
        readonly recent: boolean;
      }
    | { readonly kind: "stale" }
    | { readonly kind: "unknown" };
}

const withNames = (checks: readonly Check[]): string =>
  checks.map((check) => quoted(nameOf(check))).join(", ");

/** Whether a queued pull request can be proved now, must wait, or leaves the queue. */
export const readiness = (candidate: Candidate): Readiness => {
  const { queued } = candidate;
  if (queued.kind === "unknown") {
    return {
      kind: "wait",
      reason: "GitHub did not say who may write to the repository",
    };
  }
  if (queued.kind === "none" && queued.recent) {
    return {
      kind: "wait",
      reason:
        "the label is new and no queue comment from someone who can write is there yet",
    };
  }
  if (queued.kind === "none") {
    return {
      kind: "bounce",
      reason: `it carries the ${quoted(LABEL)} label but no queue comment from someone who can write to this repository: a comment \`${queueComment("<head>")}\` from them, naming the head, queues it`,
    };
  }
  if (queued.kind === "stale") {
    return {
      kind: "bounce",
      reason: `its queue comment is older than the last time it left the queue, so it no longer counts: a new comment \`${queueComment("<head>")}\` from someone who can write queues it again`,
    };
  }
  if (queued.head !== candidate.head) {
    return {
      kind: "bounce",
      reason: `its head moved from ${short(queued.head)} to ${short(candidate.head)} after it was queued; queue it again once the new head is ready`,
    };
  }
  if (candidate.isDraft) {
    return {
      kind: "bounce",
      reason: "it is a draft: mark it ready for review, then queue it again",
    };
  }
  const checks = newestPerCheck(candidate.checks);
  const failed = checks.filter((check) => outcomeOf(check) === "failed");
  if (failed.length > 0) {
    return {
      kind: "bounce",
      reason: `checks that did not pass on its head: ${withNames(failed)}`,
    };
  }
  if (checks.length === 0) {
    return { kind: "wait", reason: "no check has reported on its head yet" };
  }
  const pending = checks.filter((check) => outcomeOf(check) === "pending");
  return pending.length === 0
    ? { kind: "ready" }
    : {
        kind: "wait",
        reason: `checks still running on its head: ${withNames(pending)}`,
      };
};

export interface Proof {
  /** The result of CI on the rebased head: `success`, `failure`, `cancelled`, `skipped`. */
  readonly proved: string;
  readonly runUrl: string;
  /** The prefix of the train that ends with it, 1-based, and the pull requests ahead of it there. */
  readonly prefix: number;
  readonly ahead: readonly number[];
  /** The head that was rebased, and main's tip it was rebased onto. */
  readonly head: string;
  /**
   * The commit main must be on for it to merge: main's tip the train started from for the first,
   * the commit the one before it merged as for the rest.
   */
  readonly base: string;
  /** The pull request as it is now. */
  readonly open: boolean;
  readonly queued: boolean;
  readonly headNow: string;
  /** The branch it merges into now: its author can change that during the proof. */
  readonly baseNow: string;
  /** Main's tip as it is now. */
  readonly mainNow: string;
}

export type Verdict =
  | { readonly kind: "merge" }
  | { readonly kind: "keep"; readonly reason: string }
  | { readonly kind: "bounce"; readonly reason: string };

/** Where a proof ran, as a comment says it: the train's prefix in the Land run. */
const provedAt = (proof: Proof): string => {
  const ahead =
    proof.ahead.length === 0
      ? ""
      : ` behind ${proof.ahead.map((number) => `#${number}`).join(", ")}`;
  return `rebased onto main's ${short(proof.base)}${ahead} (${quoted(prefixLabel(proof.prefix))} of ${proof.runUrl})`;
};

/** What to do with a pull request once CI has run on its prefix of the train. */
export const afterProof = (proof: Proof): Verdict => {
  if (proof.baseNow !== "main") {
    return {
      kind: "bounce",
      reason: `it now merges into ${quoted(proof.baseNow)}, and the lander lands into \`main\` only`,
    };
  }
  if (!(proof.open && proof.queued)) {
    return {
      kind: "keep",
      reason:
        "it is no longer queued by a current approval of this head, or GitHub did not say; the next pick reads it again",
    };
  }
  if (proof.headNow !== proof.head) {
    return {
      kind: "bounce",
      reason: `its head moved from ${short(proof.head)} to ${short(proof.headNow)} while it was proved; queue it again once the new head is ready`,
    };
  }
  if (proof.proved === "cancelled") {
    // A job that runs out of time ends cancelled too: proving it again would hold up the queue.
    return {
      kind: "bounce",
      reason: `its proof was cancelled or ran out of time, ${provedAt(proof)}. Queue it again once that is understood`,
    };
  }
  if (proof.proved !== "success") {
    return {
      kind: "bounce",
      reason: `CI failed on it ${provedAt(proof)}. Rebase on main, fix, push, and queue it again`,
    };
  }
  if (proof.mainNow !== proof.base) {
    return {
      kind: "keep",
      reason: `main moved from ${short(proof.base)} to ${short(proof.mainNow)} while it was proved; it is proved again on the new tip`,
    };
  }
  return { kind: "merge" };
};

// Refusals that pass with time: main moved between the last look and the merge, GitHub failed, or
// the token's allowance ran out. Anything else says something about the pull request.
const PASSING_REFUSAL =
  /base branch was modified|HTTP 5\d\d|HTTP 429|rate limit/iu;
const HTTP_STATUS = /HTTP \d{3}/u;

/**
 * Whether a refused merge keeps the pull request queued, to be proved again, or bounces it. An
 * answer with no HTTP status never reached GitHub's decision (a dropped connection), so it passes.
 */
export const refusalPasses = (message: string): boolean =>
  PASSING_REFUSAL.test(message) || !HTTP_STATUS.test(message);

/** One job of the Land run, as the Actions API lists it. */
export interface Job {
  readonly name: string;
  /** `queued`, `in_progress`, `completed`, … */
  readonly status: string;
  /** `success`, `failure`, `cancelled`, `timed_out`, `skipped`, …; null until completed. */
  readonly conclusion: string | null;
}

const JOB_NAME = /^prefix-(?<prefix>[1-9]\d*) \/ (?<job>\S.*)$/u;

/** The prefix and the ci.yml job a Land run's job belongs to, or undefined for pick, finish, … */
export const parseJobName = (
  name: string
): { readonly prefix: number; readonly job: string } | undefined => {
  const groups = JOB_NAME.exec(name)?.groups;
  return groups?.prefix === undefined || groups.job === undefined
    ? undefined
    : { job: groups.job, prefix: Number(groups.prefix) };
};

/**
 * What CI said about one prefix: `missing` when neither GitHub's list of jobs nor the matrix's
 * result settles it, so nothing is decided about that prefix.
 */
export type PrefixOutcome = "passed" | "failed" | "cancelled" | "missing";

const PASSES = new Set(["success", "skipped", "neutral"]);
const CANCELLED = new Set(["cancelled", "timed_out"]);

/** The matrix's result as a whole (`needs.prove.result`), read as the one prefix's own. */
const MATRIX_RESULT = new Map<string, PrefixOutcome>([
  ["cancelled", "cancelled"],
  ["failure", "failed"],
  ["success", "passed"],
]);

/** One prefix's outcome from the jobs named for it; `missing` when they do not settle it. */
const prefixOutcomeOf = (own: readonly Job[]): PrefixOutcome => {
  const done = own.filter((job) => job.status === "completed");
  if (done.some((job) => CANCELLED.has(job.conclusion ?? ""))) {
    return "cancelled";
  }
  if (done.some((job) => !PASSES.has(job.conclusion ?? ""))) {
    return "failed";
  }
  const check = own.find((job) => parseJobName(job.name)?.job === "check");
  const settled = check?.status === "completed" && done.length === own.length;
  return settled && check.conclusion === "success" ? "passed" : "missing";
};

/**
 * What finish read of the train's prefixes: each one's outcome, or `unreadable` when the jobs do
 * not say which prefix passed, so nothing may land or bounce on them.
 */
export type PrefixReading =
  | { readonly kind: "read"; readonly outcomes: readonly PrefixOutcome[] }
  | { readonly kind: "unreadable"; readonly reason: string };

/**
 * Each prefix's outcome, from the jobs named for it. It passed when its `check` job passed and so
 * did every other job of it (ci.yml's `templates` is not among `check`'s needs); it was cancelled
 * when any of its jobs was cancelled or ran out of time; it failed when any concluded otherwise.
 *
 * `proved` is the matrix's result as a whole (`needs.prove.result`), which says only whether every
 * prefix succeeded. For a train of one it is that prefix's own result, so it settles a prefix whose
 * jobs the list did not name. For a longer train it says nothing about which prefix failed, so a
 * prefix the list does not settle (no `check` job named for it, which is also what a job name the
 * lander no longer parses looks like, or one not finished) makes the whole reading unreadable:
 * landing on it would merge blind, and bouncing on it would blame the wrong pull request.
 */
export const prefixOutcomes = (
  jobs: readonly Job[],
  count: number,
  proved: string
): PrefixReading => {
  const own = (prefix: number): Job[] =>
    jobs.filter((job) => parseJobName(job.name)?.prefix === prefix);
  if (count === 1) {
    const outcome = prefixOutcomeOf(own(1));
    return {
      kind: "read",
      outcomes: [
        outcome === "missing"
          ? (MATRIX_RESULT.get(proved) ?? "missing")
          : outcome,
      ],
    };
  }
  const prefixes = Array.from({ length: count }, (_, index) => index + 1);
  if (!jobs.some((job) => parseJobName(job.name) !== undefined)) {
    return {
      kind: "unreadable",
      reason: `no job of this run is named as a prefix's (${prefixLabel(1)} / <job>)`,
    };
  }
  const noCheck = prefixes.filter(
    (prefix) =>
      !own(prefix).some((job) => parseJobName(job.name)?.job === "check")
  );
  if (noCheck.length > 0) {
    return {
      kind: "unreadable",
      reason: `no \`check\` job is named for ${noCheck.map(prefixLabel).join(", ")}`,
    };
  }
  const outcomes = prefixes.map((prefix) => prefixOutcomeOf(own(prefix)));
  const unsettled = prefixes.filter(
    (prefix) => outcomes[prefix - 1] === "missing"
  );
  return unsettled.length === 0
    ? { kind: "read", outcomes }
    : {
        kind: "unreadable",
        reason: `the jobs of ${unsettled.map(prefixLabel).join(", ")} did not finish`,
      };
};

/**
 * The train the run after an unreadable one takes: a train of one is read from the matrix's result
 * alone, so it lands or bounces even when no job name can be read.
 */
export const TRAIN_WHEN_UNREADABLE = 1;

/**
 * How many pull requests a run's train takes: what its dispatch asked for (`train`, set to 1 by a
 * run that could not read its prefixes, since a train of one is read from the matrix's result
 * alone), else TRAIN_SIZE. Anything but a whole number from 1 to TRAIN_SIZE is TRAIN_SIZE.
 */
export const trainSize = (asked: string | undefined): number => {
  const size = Number(asked);
  return Number.isInteger(size) && size >= 1 && size <= TRAIN_SIZE
    ? size
    : TRAIN_SIZE;
};

export interface TrainVerdict {
  /** How many of the train merge, in order: the longest prefix that passed with every shorter one. */
  readonly merge: number;
  /** The prefix right after those, and what CI said about it, when there is one. */
  readonly next?: {
    readonly index: number;
    readonly outcome: Exclude<PrefixOutcome, "passed">;
  };
}

export const trainVerdict = (
  outcomes: readonly PrefixOutcome[]
): TrainVerdict => {
  const merge = outcomes.findIndex((outcome) => outcome !== "passed");
  if (merge === -1) {
    return { merge: outcomes.length };
  }
  const outcome = outcomes[merge];
  return outcome === undefined || outcome === "passed"
    ? { merge }
    : { merge, next: { index: merge, outcome } };
};

/**
 * The pull request (0-based in the train) that leaves the queue for breaking its prefix: the one
 * whose prefix failed or was cancelled while the one before passed, once every pull request ahead
 * of it landed. While one ahead of it did not land, what failed was a stack that will not be main,
 * so it stays queued and the next train proves it again; one whose result is missing stays too.
 */
export const breaker = (
  verdict: TrainVerdict,
  landed: number
): number | undefined =>
  verdict.next !== undefined &&
  verdict.next.outcome !== "missing" &&
  landed === verdict.merge
    ? verdict.next.index
    : undefined;
