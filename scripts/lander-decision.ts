// What the lander (.github/workflows/land.yml, scripts/lander.ts) decides from what it found: which
// queued pull requests make the next train, whether each is ready, what CI said about each prefix of
// the train, and what to do with each pull request once it has. Pure, so each answer has a test
// (lander.test.ts).
import { Schema } from "effect";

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

/**
 * Readiness, read twice before anything leaves the queue: what pick read of the queue at its start
 * can be older than the pull request (a head pushed and queued again while the train before it was
 * stacked), so a bounce stands only when the pull request and its queue entry, read again, still
 * say so. `reread` is asked only then. The candidate it answers on comes back with the answer.
 */
export interface Rechecked {
  readonly ready: Readiness;
  readonly candidate: Candidate;
}

export const readinessRechecked = (
  first: Candidate,
  reread: () => Candidate
): Rechecked => {
  const ready = readiness(first);
  if (ready.kind !== "bounce") {
    return { candidate: first, ready };
  }
  const again = reread();
  return { candidate: again, ready: readiness(again) };
};

/** A comment on a pull request as the queue reads it. */
export interface SeenComment {
  /** When it was written, and when it was last changed (ISO 8601). */
  readonly at: string;
  readonly updatedAt: string;
  readonly body: string;
  readonly by: string;
}

/** The queue entry a pull request's comments make, and when its comment was written. */
export interface QueueEntry {
  readonly queued: Candidate["queued"];
  readonly at: string;
}

/** How long a label may wait for its queue comment before it leaves the queue. */
export const COMMENT_GRACE_MS = 10 * 60 * 1000;

/**
 * The newest queue comment from someone who can write, read from the comments oldest first. A
 * comment changed after it was written does not count: what was approved is what was written, and
 * an edit could name another head under the same approval. `permission` answers what GitHub says
 * someone may do, undefined when it did not answer; `unlabeled` and `labeled` are when the label
 * last came off and went on ("" for never).
 */
export const queueEntry = (
  seen: {
    readonly comments: readonly SeenComment[];
    readonly labeled: string;
    readonly unlabeled: string;
    readonly now: number;
  },
  permission: (login: string) => string | undefined
): QueueEntry => {
  for (const each of seen.comments.toReversed()) {
    const head = queuedHead(each.body);
    if (head === undefined || each.updatedAt !== each.at) {
      continue;
    }
    const may = permission(each.by);
    if (may === undefined) {
      return { at: each.at, queued: { kind: "unknown" } };
    }
    if (canWrite(may)) {
      // Taken out of the queue after this comment (bounced, cancelled): a new one queues it again.
      return each.at <= seen.unlabeled
        ? { at: each.at, queued: { kind: "stale" } }
        : { at: each.at, queued: { by: each.by, head, kind: "by-writer" } };
    }
  }
  const recent =
    seen.labeled !== "" &&
    seen.now - Date.parse(seen.labeled) < COMMENT_GRACE_MS;
  return { at: "", queued: { kind: "none", recent } };
};

/**
 * Takes a pull request out of the queue, saying why first: a bounce whose comment did not go out
 * keeps the label, so the next run decides again and says it then, and nothing leaves the queue
 * unexplained. `out` once both happened, `said` when the label would not come off (the next run
 * says it again), `unsaid` when the comment failed and the label stays.
 */
export const bounceInOrder = (
  say: () => boolean,
  unqueue: () => boolean
): "out" | "said" | "unsaid" => {
  if (!say()) {
    return "unsaid";
  }
  return unqueue() ? "out" : "said";
};

/**
 * A pull request that does not rebase onto the train so far: it leaves the queue only when it does
 * not rebase onto main itself. A conflict with those ahead of it is theirs as much as its own, and
 * whether they land decides it, so it waits for the next train.
 */
export const afterConflict = (
  ahead: number,
  withMain: "conflict" | "clean"
): "bounce" | "wait" =>
  ahead === 0 || withMain === "conflict" ? "bounce" : "wait";

/**
 * What a push of a prefix's branch said: `refused` when GitHub took it and declined it (a push rule,
 * push protection, a file too large), which is about the commits that pull request adds; `unreached`
 * for anything else (a dropped connection, a timeout), which says nothing about it.
 */
export type PushAnswer =
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "unreached"; readonly reason: string };

const REMOTE_REJECTED = /! \[remote rejected\][^\n(]*\((?<why>[^)\n]*)\)/u;
const REMOTE_ERROR = /^remote: (?:error: )?(?<line>\S.*)$/gmu;
// GitHub's own reason codes (GH013: a repository rule, GH001: a file too large).
const GITHUB_SAID = /^GH\d+/u;

export const pushAnswer = (said: string): PushAnswer => {
  const rejected = REMOTE_REJECTED.exec(said)?.groups?.why;
  const lines = said.split("\n").filter((line) => line.trim() !== "");
  if (rejected === undefined) {
    return { kind: "unreached", reason: lines.at(-1) ?? "" };
  }
  const remote = [...said.matchAll(REMOTE_ERROR)]
    .flatMap((match) => {
      const line = match.groups?.line ?? "";
      return GITHUB_SAID.test(line) ? [line] : [];
    })
    .slice(0, 2);
  return { kind: "refused", reason: [rejected, ...remote].join("; ") };
};

/** How a pull request of the train is named in a log line, never `#undefined`. */
export const pullRef = (number: number | undefined): string =>
  number === undefined ? "a pull request of this train" : `#${number}`;

/**
 * Whether `landed` is said after a merge: whenever it may have gone through, an answer of GitHub's
 * included that never came. The README job it starts is safe to run for nothing.
 */
export const saysLanded = (
  merge: "merged" | "refused" | "no-answer"
): boolean => merge !== "refused";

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
 * A job of ci.yml, which every prefix must show passed. The list is every job ci.yml has, read from
 * the very ci.yml the proof ran (requiredJobs), so a job added to CI is required the moment it is
 * added, with nothing else to keep in step.
 */
export interface RequiredJob {
  readonly id: string;
  /** Its `name:` in ci.yml, if it has one: `${{ … }}` in it is whatever the matrix puts there. */
  readonly name?: string | undefined;
  /** It calls a reusable workflow, whose own jobs are listed as `<it> / <their job>`. */
  readonly calls: boolean;
  /**
   * It has an `if:` of its own that does not always run: a skip by its own condition passes
   * (`registry` runs on pull requests only). Any other job passes only by succeeding.
   */
  readonly mayBeSkipped: boolean;
}

/** A job of ci.yml, as far as the lander reads it. */
const CiJob = Schema.Struct({
  if: Schema.optional(Schema.Union([Schema.String, Schema.Boolean])),
  name: Schema.optional(Schema.String),
  uses: Schema.optional(Schema.String),
});

/** ci.yml as the lander reads it: its jobs, by id. */
export const CiWorkflow = Schema.Struct({
  jobs: Schema.Record(Schema.String, CiJob),
});

const ALWAYS = /\balways\(\)/u;
const EXPRESSION = /\$\{\{.*?\}\}/u;
const SPECIAL = /[.*+?^${}()|[\]\\]/gu;

const literally = (text: string): string => text.replaceAll(SPECIAL, "\\$&");

const skippable = (condition: string | boolean | undefined): boolean => {
  if (condition === undefined) {
    return false;
  }
  return condition === false || (condition !== true && !ALWAYS.test(condition));
};

/** Every job of ci.yml, as a prefix's proof requires it. */
export const requiredJobs = (
  workflow: typeof CiWorkflow.Type
): RequiredJob[] => {
  const jobs = Object.entries(workflow.jobs);
  if (jobs.length === 0) {
    throw new Error("ci.yml lists no jobs");
  }
  return jobs.map(([id, job]) => {
    const base = {
      calls: job.uses !== undefined,
      id,
      mayBeSkipped: skippable(job.if),
    };
    if (job.name === undefined) {
      return base;
    }
    if (job.name.split(EXPRESSION).join("").trim() === "") {
      throw new Error(
        `ci.yml's job ${id} is named by an expression alone, so its jobs cannot be told apart`
      );
    }
    return { ...base, name: job.name };
  });
};

/**
 * What a required job's jobs are called in GitHub's list, after `prefix-<n> / `: its name with any
 * expression standing for anything, or its id, which GitHub follows with the matrix's values.
 */
export const jobPattern = (job: RequiredJob): RegExp => {
  const named =
    job.name === undefined
      ? `${literally(job.id)}(?: \\(.+\\))?`
      : job.name.split(EXPRESSION).map(literally).join(".+");
  return new RegExp(`^${named}${job.calls ? " / .+" : ""}$`, "u");
};

/**
 * What CI said about one prefix: `unknown` when the jobs and the matrix's result together give no
 * complete answer, so nothing is decided about that prefix: it neither lands nor bounces.
 */
export type PrefixOutcome = "passed" | "failed" | "cancelled" | "unknown";

/** What the jobs named for one prefix say, before the matrix's result is weighed. */
type Listed =
  | { readonly kind: "failed" | "cancelled" | "green" }
  | { readonly kind: "incomplete"; readonly reason: string };

const ENDED_EARLY = new Set(["cancelled", "timed_out"]);
const NOT_A_FAILURE = new Set(["success", "skipped", "neutral"]);

/**
 * Green only as a complete positive answer: every required job is listed, finished, and each of its
 * jobs succeeded (or skipped by its own condition). A job missing from the list is no answer, never
 * a pass. A failure or cancellation of any job listed for it decides it first.
 */
const listedOutcome = (
  own: readonly Job[],
  required: readonly RequiredJob[]
): Listed => {
  const done = own.filter((job) => job.status === "completed");
  if (done.some((job) => ENDED_EARLY.has(job.conclusion ?? ""))) {
    return { kind: "cancelled" };
  }
  if (done.some((job) => !NOT_A_FAILURE.has(job.conclusion ?? ""))) {
    return { kind: "failed" };
  }
  if (required.length === 0) {
    return { kind: "incomplete", reason: "ci.yml's jobs are not known" };
  }
  for (const each of required) {
    const pattern = jobPattern(each);
    const legs = own.filter((job) =>
      pattern.test(parseJobName(job.name)?.job ?? "")
    );
    if (legs.length === 0) {
      return { kind: "incomplete", reason: `\`${each.id}\` is not listed` };
    }
    if (legs.some((leg) => leg.status !== "completed")) {
      return { kind: "incomplete", reason: `\`${each.id}\` did not finish` };
    }
    const passed = legs.every(
      (leg) =>
        leg.conclusion === "success" ||
        (each.mayBeSkipped && leg.conclusion === "skipped")
    );
    if (!passed) {
      return { kind: "incomplete", reason: `\`${each.id}\` did not succeed` };
    }
  }
  return { kind: "green" };
};

/** The matrix's result as a whole (`needs.prove.result`), read as the one prefix's own. */
const MATRIX_RESULT = new Map<string, PrefixOutcome>([
  ["cancelled", "cancelled"],
  ["failure", "failed"],
  ["success", "passed"],
]);

/** Each prefix's outcome, and why each one that is unknown is, a line each for the run's log. */
export interface PrefixReading {
  readonly outcomes: readonly PrefixOutcome[];
  readonly unknown: readonly string[];
}

const allUnknown = (count: number, why: string): PrefixReading => ({
  outcomes: Array.from({ length: count }, (): PrefixOutcome => "unknown"),
  unknown: [why],
});

/**
 * Each prefix's outcome, from the jobs named for it and the matrix's result (`proved`, which is
 * `needs.prove.result`: `success` only when every job of every prefix succeeded).
 *
 * A train of one: a job listed as failed or cancelled decides it; otherwise the matrix's result is
 * that one prefix's own complete result, GitHub's answer over every job of its ci.yml call, which
 * settles it even when no job name can be read. Anything else is unknown.
 *
 * A longer train: a prefix passed only when its jobs are a complete positive answer (listedOutcome)
 * and the matrix's result agrees. They disagree when the matrix says success while a prefix's jobs
 * say otherwise, or when every prefix's jobs passed and the matrix says it did not: then the list
 * is missing something, and every prefix is unknown. A prefix whose jobs are incomplete is unknown.
 */
export const prefixOutcomes = (
  jobs: readonly Job[],
  count: number,
  proved: string,
  required: readonly RequiredJob[]
): PrefixReading => {
  const listed = Array.from({ length: count }, (_, index) =>
    listedOutcome(
      jobs.filter((job) => parseJobName(job.name)?.prefix === index + 1),
      required
    )
  );
  const [only] = listed;
  if (count === 1 && only !== undefined) {
    if (only.kind === "failed" || only.kind === "cancelled") {
      return { outcomes: [only.kind], unknown: [] };
    }
    const own = MATRIX_RESULT.get(proved);
    return own === undefined
      ? allUnknown(
          1,
          `${prefixLabel(1)}: the matrix's result is ${quoted(proved)}`
        )
      : { outcomes: [own], unknown: [] };
  }
  const bad = listed.findIndex(
    (each) => each.kind === "failed" || each.kind === "cancelled"
  );
  if (proved === "success" && bad !== -1) {
    return allUnknown(
      count,
      `the matrix says every prefix succeeded, but the jobs of ${prefixLabel(bad + 1)} say ${listed[bad]?.kind}`
    );
  }
  if (proved !== "success" && listed.every((each) => each.kind === "green")) {
    return allUnknown(
      count,
      `every prefix's jobs passed, but the matrix's result is ${quoted(proved)}`
    );
  }
  const outcomes = listed.map((each): PrefixOutcome => {
    if (each.kind === "green") {
      return "passed";
    }
    return each.kind === "incomplete" ? "unknown" : each.kind;
  });
  const unknown = listed.flatMap((each, index) =>
    each.kind === "incomplete"
      ? [`${prefixLabel(index + 1)}: ${each.reason}`]
      : []
  );
  return { outcomes, unknown };
};

/**
 * The train the run after one with an unknown prefix takes: a train of one is read from the
 * matrix's result alone, so it lands or bounces even when no job name can be read.
 */
export const TRAIN_WHEN_UNREADABLE = 1;

/**
 * How many pull requests a run's train takes when nothing says otherwise: what its dispatch asked
 * for (`train`), else TRAIN_SIZE. Anything but a whole number from 1 to TRAIN_SIZE is TRAIN_SIZE.
 */
export const trainSize = (asked: string | undefined): number => {
  const size = Number(asked);
  return Number.isInteger(size) && size >= 1 && size <= TRAIN_SIZE
    ? size
    : TRAIN_SIZE;
};

/**
 * The title of the annotation a finish leaves when a prefix of its train was unknown: the next run
 * that has a train reads it, whatever started that run, and takes a train of one. A workflow
 * command's title holds no `:` or `,`.
 */
export const SMALL_TRAIN = "Lander next train of one";

/** Whether the next train is one pull request: a prefix of this one was unknown. */
export const wantsSmallTrain = (outcomes: readonly PrefixOutcome[]): boolean =>
  outcomes.includes("unknown");

/**
 * Whether an earlier Land run's finish got to say anything: it finished, passing or failing. A run
 * whose finish was skipped (nothing ready, nothing queued) or cancelled says nothing, and the one
 * before it is read instead.
 */
export const finishSettled = (conclusion: string | null | undefined): boolean =>
  conclusion === "success" || conclusion === "failure";

/**
 * What the latest earlier finish that settled asked of the next train: `small` when it left the
 * annotation, `default` when it did not or there is none, `unread` when GitHub did not answer.
 */
export type PreviousTrain = "small" | "default" | "unread";

export const previousTrain = (titles: readonly string[]): PreviousTrain =>
  titles.includes(SMALL_TRAIN) ? "small" : "default";

/**
 * The size of this run's train: one after a train with an unknown prefix, or when that could not be
 * read (a smaller train is never less safe, only slower), else what the dispatch asked for.
 */
export const nextTrainSize = (
  asked: string | undefined,
  previous: PreviousTrain
): number =>
  previous === "default" ? trainSize(asked) : TRAIN_WHEN_UNREADABLE;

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
 * so it stays queued and the next train proves it again; one whose result is unknown stays too.
 */
export const breaker = (
  verdict: TrainVerdict,
  landed: number
): number | undefined =>
  verdict.next !== undefined &&
  verdict.next.outcome !== "unknown" &&
  landed === verdict.merge
    ? verdict.next.index
    : undefined;
