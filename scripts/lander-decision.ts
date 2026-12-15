// What the lander (.github/workflows/land.yml, scripts/lander.ts) decides from what it found: which
// queued pull request goes next, whether it is ready, and what to do once CI has run on it rebased
// onto main. Pure, so each answer has a test (lander.test.ts).
import type { Check } from "./land-decision.ts";
import { nameOf, newestPerCheck, outcomeOf, short } from "./land-decision.ts";

/** The label that queues a pull request. */
export const LABEL = "land";

/** The branch the lander pushes a rebased head to, so CI can check that exact commit out. */
export const queueBranch = (number: number): string => `land-queue/${number}`;

/** Repository roles that may queue a pull request: those that can push to it anyway. */
const WRITERS = new Set(["admin", "maintain", "write"]);

export const canWrite = (permission: string): boolean =>
  WRITERS.has(permission);

export interface Queued {
  readonly number: number;
  /** When the label was last added (ISO 8601). */
  readonly labeledAt: string;
}

/** Oldest label first, so pull requests land in the order they were queued. */
export const queueOrder = <T extends Queued>(queued: readonly T[]): T[] =>
  queued.toSorted(
    (left, right) =>
      left.labeledAt.localeCompare(right.labeledAt) ||
      left.number - right.number
  );

export type Readiness =
  | { readonly kind: "ready" }
  | { readonly kind: "wait"; readonly reason: string }
  | { readonly kind: "bounce"; readonly reason: string };

export interface Candidate {
  readonly isDraft: boolean;
  readonly checks: readonly Check[];
  /** Who added the label, and whether they can write to the repository. */
  readonly labeledBy: string;
  readonly labelerCanWrite: boolean;
}

/** Whether a queued pull request can be proved now, must wait, or leaves the queue. */
export const readiness = (candidate: Candidate): Readiness => {
  if (!candidate.labelerCanWrite) {
    return {
      kind: "bounce",
      reason: `the \`${LABEL}\` label was added by \`${candidate.labeledBy}\`, who cannot write to this repository; only someone who can queues a pull request`,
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
      reason: `checks that did not pass on its head: ${failed.map(nameOf).join(", ")}`,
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
        reason: `checks still running on its head: ${pending.map(nameOf).join(", ")}`,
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
  /** Main's tip as it is now. */
  readonly mainNow: string;
}

export type Verdict =
  | { readonly kind: "merge" }
  | { readonly kind: "keep"; readonly reason: string }
  | { readonly kind: "bounce"; readonly reason: string };

/** What to do with a pull request once CI has run on it rebased onto main. */
export const afterProof = (proof: Proof): Verdict => {
  if (!(proof.open && proof.queued)) {
    return { kind: "keep", reason: "it left the queue while it was proved" };
  }
  if (proof.proved === "cancelled") {
    return {
      kind: "keep",
      reason: "its proof was cancelled; it is proved again",
    };
  }
  if (proof.proved !== "success") {
    return {
      kind: "bounce",
      reason: `CI failed on it rebased onto main's ${short(proof.base)}: ${proof.runUrl}. Rebase on main, fix, push, and queue it again`,
    };
  }
  if (proof.headNow !== proof.head) {
    return {
      kind: "keep",
      reason: `its head moved from ${short(proof.head)} to ${short(proof.headNow)} while it was proved; the new head is proved once its checks pass`,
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
