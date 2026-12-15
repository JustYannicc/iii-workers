// What the lander (.github/workflows/land.yml, scripts/lander.ts) decides from what it found: which
// queued pull request goes next, whether it is ready, and what to do once CI has run on it rebased
// onto main. Pure, so each answer has a test (lander.test.ts).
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

/** The branch the lander pushes a rebased head to, so CI can check that exact commit out. */
export const queueBranch = (number: number): string => `land-queue/${number}`;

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
  /** The head that was rebased, and main's tip it was rebased onto. */
  readonly head: string;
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

/** What to do with a pull request once CI has run on it rebased onto main. */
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
      reason: `its proof was cancelled or ran out of time: ${proof.runUrl}. Queue it again once that is understood`,
    };
  }
  if (proof.proved !== "success") {
    return {
      kind: "bounce",
      reason: `CI failed on it rebased onto main's ${short(proof.base)}: ${proof.runUrl}. Rebase on main, fix, push, and queue it again`,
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
