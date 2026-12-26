// What the queue of the lander (.github/workflows/land.yml, scripts/lander.ts) is, read from the
// one record it keeps: comments, which are only ever added. A writer's approval queues one exact
// head; the lander's verdict on that head ends it. The `land` label only lists where to look, and
// the lander never takes it off, so nothing it does can race a person queueing again. Pure, so
// each answer has a test (lander-queue.test.ts).
import type { Check } from "./land-decision.ts";
import {
  byHandState,
  isByHandCheck,
  nameOf,
  newestPerCheck,
  outcomeOf,
} from "./land-decision.ts";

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

/**
 * The title of the annotation finish leaves when it could not comment that what landed is not the
 * tree CI passed. It is no verdict (the pull request merged), so no run reads it back; it fails
 * the run, as an unsaid verdict does, so a person sees it.
 */
export const UNMATCHED_TITLE = "Lander landed unmatched";

/** The message of a verdict's annotation; the reason follows for whoever reads the run. */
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
const UNKNOWN_PERMISSION_REASON =
  "GitHub did not say who may write to the repository";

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
  /** GitHub did not let the lander read enough queue state to decide. */
  | { readonly kind: "unknown"; readonly reason: string };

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
 * did not answer. An approval written before `oldest` (windowStart; the lander always gives it) has
 * lapsed: the verdicts that could have ended it may no longer be read.
 */
export const queueEntry = (
  comments: readonly SeenComment[],
  noted: readonly NotedVerdict[],
  permission: (login: string) => string | undefined,
  oldest = ""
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
        each.at >= oldest &&
        writes(each.by)
    );
  if (approval === undefined) {
    return unknown
      ? { kind: "unknown", reason: UNKNOWN_PERMISSION_REASON }
      : { kind: "none" };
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
    ? { kind: "unknown", reason: UNKNOWN_PERMISSION_REASON }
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
      reason: `it merges into ${quoted(candidate.base)}, and the lander lands into \`main\` only: land the pull request of that branch first`,
    };
  }
  if (candidate.isDraft) {
    return {
      kind: "bounce",
      reason: "it is a draft: mark it ready for review, then queue it again",
    };
  }
  const checks = newestPerCheck(candidate.checks);
  const failed = checks.filter(
    (check) => outcomeOf(check) === "failed" && !isByHandCheck(nameOf(check))
  );
  if (failed.length > 0) {
    return {
      kind: "bounce",
      reason: `checks that did not pass on its head: ${withNames(failed)}`,
    };
  }
  const pending = checks.filter((check) => outcomeOf(check) === "pending");
  // After those: by-hand fails too on what another check fails on, and that one says what is wrong, so
  // it waits for them. By itself it is a pin, a lint configuration or a check that changed, or a
  // cancelled run, and bounces. A missing one (a head older than the job, or a run renamed or deleted)
  // does not: the train's own run on the rebased tree has its `prefix-<n> / by-hand`, and no prefix
  // lands without it complete and green (lander-decision.ts).
  if (byHandState(candidate.checks) === "failed" && pending.length === 0) {
    return {
      kind: "bounce",
      reason:
        "the by-hand check did not pass: send it for an independent read and merge it by hand",
    };
  }
  if (checks.length === 0) {
    return { kind: "wait", reason: "no check has reported on its head yet" };
  }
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
 * What becomes of a verdict once the pull request is read again: `post` it as a comment (an
 * annotation when that fails), `note` it only as an annotation of the run, or `drop` it.
 */
export type VerdictStep =
  | { readonly kind: "post"; readonly reason: string }
  | { readonly kind: "note"; readonly reason: string }
  | { readonly kind: "drop" };

/**
 * Every verdict, whatever found it (readiness, a rebase, a push, CI, a merge), goes through this
 * with the pull request read again (`now`, undefined when that read failed). It is posted only
 * while the pull request is open and still queued at the very head the verdict is on; one found
 * by readiness only if readiness, read again, still finds one, and as it says now. A new head or a
 * close drops it: the next run reads the pull request as it is then. When the read failed, or did
 * not say who may write, it is noted as an annotation only: that names its head, so it takes out
 * no later head and no approval written after the run, and without it the same pull request
 * would be proved, and fail, on every run.
 */
export const verdictStep = (
  verdict: {
    readonly head: string;
    readonly reason: string;
    readonly byReadiness: boolean;
  },
  now: Reread | undefined
): VerdictStep => {
  if (now === undefined) {
    return { kind: "note", reason: verdict.reason };
  }
  const { candidate } = now;
  if (!now.open || candidate.head !== verdict.head) {
    return { kind: "drop" };
  }
  if (candidate.queued.kind === "unknown") {
    return { kind: "note", reason: verdict.reason };
  }
  if (
    candidate.queued.kind === "none" ||
    candidate.queued.head !== verdict.head
  ) {
    return { kind: "drop" };
  }
  if (!verdict.byReadiness) {
    return { kind: "post", reason: verdict.reason };
  }
  const ready = readiness(candidate);
  return ready.kind === "bounce"
    ? { kind: "post", reason: ready.reason }
    : { kind: "drop" };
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

/**
 * How long an approval queues a pull request, and so how far back verdicts left as annotations
 * are read: one window, so an annotation never ages out while the approval it ended still counts.
 * A pull request still waiting after this is queued again with `pnpm land`.
 */
export const QUEUE_WINDOW_DAYS = 3;

/** The oldest moment (ISO 8601) an approval written at `nowMs` or later still counts from. */
export const windowStart = (nowMs: number): string =>
  new Date(nowMs - QUEUE_WINDOW_DAYS * 24 * 3600 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/u, "Z");

/**
 * At most how many listed pull requests one pick reads the comments of. The label is never taken
 * off, so the listed set only grows: pick reads only open ones with activity inside the window (an
 * approval is activity), and of those at most this many, each a call or two, well inside pick's ten
 * minutes with the train's rebases and pushes.
 */
export const MOST_READ = 25;

/** A pull request as the label's listing shows it: open, and when anything last happened on it. */
export interface Listed {
  readonly number: number;
  readonly state: string;
  readonly updatedAt: string;
}

/**
 * Which listed pull requests a pick reads: open, active since `oldest`, least recently active first
 * (the queue lands its oldest approval first, so a cap that read the newest would starve its head
 * until it lapsed), at most `most`. A closed or merged one is never read.
 */
/** The listed pull requests a pick reads, and how many more it leaves for a later run. */
export interface ToRead {
  readonly read: readonly number[];
  readonly unread: number;
}

export const toRead = (
  listed: readonly Listed[],
  oldest: string,
  most: number = MOST_READ
): ToRead => {
  const live = listed
    .filter((each) => each.state === "open" && each.updatedAt >= oldest)
    .toSorted(
      (left, right) =>
        left.updatedAt.localeCompare(right.updatedAt) ||
        left.number - right.number
    );
  return {
    read: live.slice(0, most).map((each) => each.number),
    unread: Math.max(0, live.length - most),
  };
};
