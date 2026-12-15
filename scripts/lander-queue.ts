// What the queue of the lander (.github/workflows/land.yml, scripts/lander.ts) is, read from the
// one record it keeps: comments, which are only ever added. A writer's approval queues one exact
// head; the lander's verdict on that head ends it. The `land` label only lists where to look, and
// the lander never takes it off, so nothing it does can race a person queueing again. Pure, so
// each answer has a test (lander-queue.test.ts).
import type { Check } from "./land-decision.ts";
import { nameOf, newestPerCheck, outcomeOf } from "./land-decision.ts";

/** The label that lists a pull request for the lander to read; it queues nothing by itself. */
export const LABEL = "land";

/**
 * The comment that queues a pull request at one exact head. Only one from someone who can write to
 * the repository counts, only while it names the head, and only until a verdict on that head
 * follows it: a push after it, or a verdict, takes the pull request out of the queue, and a new one
 * (`pnpm land`) queues it again.
 */
export const queueComment = (head: string): string =>
  `Queued to land at ${head}.`;

const QUEUE_COMMENT = /^Queued to land at (?<head>[0-9a-f]{40})\.$/u;

/** The head a comment queues, if it is a queue comment. */
export const queuedHead = (body: string): string | undefined =>
  QUEUE_COMMENT.exec(body.trim())?.groups?.head;

/** The lander's verdict on one head: it did not land, and why. It ends every approval before it. */
export const verdictComment = (head: string, reason: string): string =>
  `Not landed at ${head}: ${reason}.`;

const VERDICT_COMMENT = /^Not landed at (?<head>[0-9a-f]{40}):/u;

/** The head a comment gives a verdict on, if it is a verdict. */
export const verdictHead = (body: string): string | undefined =>
  VERDICT_COMMENT.exec(body.trim())?.groups?.head;

/**
 * The title of the annotation a Land run leaves when it could not post a verdict: the next runs
 * read it from that run's pick or finish job and treat it as the verdict. A workflow command's
 * title holds no `:` or `,`.
 */
export const VERDICT_TITLE = "Lander verdict";

/** The message of that annotation; the reason follows for whoever reads the run. */
export const verdictNote = (
  number: number,
  head: string,
  reason: string
): string => `#${number} at ${head}: ${reason}`;

const VERDICT_NOTE = /^#(?<number>[1-9]\d*) at (?<head>[0-9a-f]{40}):/u;

export const parseVerdictNote = (
  message: string
): { readonly number: number; readonly head: string } | undefined => {
  const groups = VERDICT_NOTE.exec(message)?.groups;
  return groups?.number === undefined || groups.head === undefined
    ? undefined
    : { head: groups.head, number: Number(groups.number) };
};

/** The login GitHub Actions' token comments as: the lander's verdicts come from it. */
export const ACTIONS_LOGIN = "github-actions[bot]";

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

/** A comment on a pull request as the queue reads it. */
export interface SeenComment {
  /** GitHub's id for it: ids only grow, so the larger one was written later. */
  readonly id: number;
  /** When it was written, and when it was last changed (ISO 8601). */
  readonly at: string;
  readonly updatedAt: string;
  readonly body: string;
  readonly by: string;
}

/**
 * A verdict found somewhere else than a comment: an annotation of a Land run, which cannot be
 * ordered by id. `at` is when the job that left it completed, so it is never earlier than the
 * verdict itself: an approval written while that job ran counts as older, the safe side.
 */
export interface NotedVerdict {
  readonly head: string;
  readonly at: string;
}

export type Queued =
  /** A writer's approval of this head, with no verdict on the head after it. */
  | {
      readonly kind: "approved";
      readonly head: string;
      readonly by: string;
      readonly at: string;
    }
  /** No current approval: never queued, queued at another head, or a verdict came after it. */
  | { readonly kind: "none" }
  /** GitHub did not say who may write, so it is not known. */
  | { readonly kind: "unknown" };

const after = (
  verdict: { readonly id?: number; readonly at: string },
  approval: SeenComment
): boolean =>
  verdict.id === undefined
    ? verdict.at >= approval.at
    : verdict.id > approval.id;

/**
 * The queue entry a pull request's comments (oldest first) and its noted verdicts make: its newest
 * approval by a writer, never edited since, unless a verdict on the same head came after it. An
 * edited comment does not count: what was approved is what was written, and an edit could name
 * another head under the same approval. A verdict counts when the lander wrote it, or a writer
 * (`pnpm land --cancel`). `permission` answers what GitHub says someone may do, undefined when it
 * did not answer.
 */
export const queueEntry = (
  comments: readonly SeenComment[],
  noted: readonly NotedVerdict[],
  permission: (login: string) => string | undefined
): Queued => {
  let unknown = false;
  const writes = (login: string): boolean => {
    const may = permission(login);
    unknown ||= may === undefined;
    return may !== undefined && canWrite(may);
  };
  const approval = comments
    .toReversed()
    .find(
      (each) =>
        queuedHead(each.body) !== undefined &&
        each.updatedAt === each.at &&
        writes(each.by)
    );
  if (approval === undefined) {
    return unknown ? { kind: "unknown" } : { kind: "none" };
  }
  const head = queuedHead(approval.body) ?? "";
  const verdicts = [
    ...noted.filter((each) => each.head === head),
    ...comments.filter(
      (each) =>
        verdictHead(each.body) === head &&
        (each.by === ACTIONS_LOGIN || writes(each.by))
    ),
  ];
  if (verdicts.some((each) => after(each, approval))) {
    return { kind: "none" };
  }
  return unknown
    ? { kind: "unknown" }
    : { at: approval.at, by: approval.by, head, kind: "approved" };
};

export interface InQueue {
  readonly number: number;
  /** When its approval was written (ISO 8601). */
  readonly queuedAt: string;
}

/** Oldest approval first, so pull requests land in the order they were queued. */
export const queueOrder = <T extends InQueue>(queued: readonly T[]): T[] =>
  queued.toSorted(
    (left, right) =>
      left.queuedAt.localeCompare(right.queuedAt) || left.number - right.number
  );

export type Readiness =
  | { readonly kind: "ready" }
  /** Not queued at its head: passed over without a word, since a verdict or a push said it. */
  | { readonly kind: "skip" }
  | { readonly kind: "wait"; readonly reason: string }
  | { readonly kind: "bounce"; readonly reason: string };

export interface Candidate {
  readonly isDraft: boolean;
  readonly checks: readonly Check[];
  /** The pull request's head now, and the branch it merges into. */
  readonly head: string;
  readonly base: string;
  readonly queued: Queued;
}

const withNames = (checks: readonly Check[]): string =>
  checks.map((check) => quoted(nameOf(check))).join(", ");

/** Whether a listed pull request can be proved now, must wait, is not queued, or gets a verdict. */
export const readiness = (candidate: Candidate): Readiness => {
  const { queued } = candidate;
  if (queued.kind === "unknown") {
    return {
      kind: "wait",
      reason: "GitHub did not say who may write to the repository",
    };
  }
  if (queued.kind === "none" || queued.head !== candidate.head) {
    return { kind: "skip" };
  }
  if (candidate.base !== "main") {
    return {
      kind: "bounce",
      reason: `it merges into ${quoted(candidate.base)}, and the lander lands into \`main\` only`,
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

/** A pull request read again right before a verdict on it goes out. */
export interface Reread {
  readonly open: boolean;
  readonly candidate: Candidate;
}

/**
 * Whether a verdict still stands once the pull request and its queue entry are read again: every
 * verdict, whatever found it (readiness, a rebase, a push, CI, a merge), goes through this. It
 * stands only while the pull request is open and still queued at the very head the verdict is on;
 * one found by readiness stands only if readiness, read again, still finds one, and says what it
 * says now. Anything else (a new head, closed, GitHub not saying) posts nothing: the next run reads
 * the pull request as it is then.
 */
export const verdictStands = (
  verdict: {
    readonly head: string;
    readonly reason: string;
    readonly byReadiness: boolean;
  },
  now: Reread
): { readonly reason: string } | undefined => {
  const { candidate } = now;
  const still =
    now.open &&
    candidate.head === verdict.head &&
    candidate.queued.kind === "approved" &&
    candidate.queued.head === verdict.head;
  if (!still) {
    return undefined;
  }
  if (!verdict.byReadiness) {
    return { reason: verdict.reason };
  }
  const ready = readiness(candidate);
  return ready.kind === "bounce" ? { reason: ready.reason } : undefined;
};

/** Where a verdict went: a comment on the pull request, else an annotation of the run. */
export type VerdictRecord = "comment" | "annotation";

export const verdictRecord = (commented: boolean): VerdictRecord =>
  commented ? "comment" : "annotation";

/** An earlier workflow run as the Actions API lists it, to tell the lander's own runs apart. */
export interface SeenRun {
  readonly path: string;
  readonly headBranch: string;
  readonly event: string;
  readonly repository: string;
  readonly headRepository: string;
}

/** What starts a Land run on main: land.yml's own `on:`. */
const LAND_EVENTS = new Set(["schedule", "workflow_dispatch", "workflow_run"]);

/**
 * Whether a run is one of the lander's own on main, whose pick and finish run main's code: only
 * those may leave a verdict or size the next train. A run from another branch, a fork or another
 * workflow could say anything.
 */
export const isLandRun = (seen: SeenRun, repository: string): boolean =>
  seen.path === ".github/workflows/land.yml" &&
  seen.headBranch === "main" &&
  LAND_EVENTS.has(seen.event) &&
  seen.repository === repository &&
  seen.headRepository === repository;

/** The jobs of a Land run whose annotations say anything: main's code runs only in these. */
export const LANDER_JOBS: ReadonlySet<string> = new Set(["pick", "finish"]);

/** How far back verdicts left as annotations are read. */
export const VERDICT_WINDOW_DAYS = 3;
