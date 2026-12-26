// What the lander (.github/workflows/land.yml, scripts/lander.ts) decides about a train: which
// queued pull requests make it, what CI said about each prefix, what to do with each pull request
// once it has, and how much of the train the time left can land. Who is queued is
// lander-queue.ts's. Pure, so each answer has a test (lander.test.ts).
import { Option, Schema } from "effect";

import { BY_HAND_CHECK, short } from "./land-decision.ts";
import { quoted } from "./lander-queue.ts";

/** How many queued pull requests one run proves at most, with one CI run on all of them together. */
export const BATCH_SIZE = 5;

/**
 * How many a run takes while a red batch has suspects left (Suspect), with a CI run on each prefix
 * of them in parallel: that tells which pull request broke it, and lands those ahead of it.
 */
export const SPLIT_SIZE = 3;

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
 * names each job of the called ci.yml `<this> / <its job>`, so `prefix-2 / all-green`.
 */
export const prefixLabel = (prefix: number): string => `prefix-${prefix}`;

/**
 * ci.yml's last job, which passes only when every regular CI job did. The separate by-hand gate is
 * checked for each prefix as well, because the reusable-workflow result includes it.
 */
export const ALL_GREEN = "all-green";

/**
 * The train: the queue walked in order, each pull request offered to `join` with those already
 * taken, until `size` have joined. `join` answers what joined, or undefined for one left out
 * (waiting, bounced, not rebasing onto the rest); nothing after the train is full is read at all.
 */
export const takeTrain = <T, R>(
  ordered: readonly T[],
  join: (each: T, taken: readonly R[]) => R | undefined,
  size: number = BATCH_SIZE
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
 * for anything else (a dropped connection, a timeout), which says nothing about it. A refusal is
 * said in a fixed phrase with GitHub's own codes (GH013: a repository rule, GH001: a file too
 * large), never the remote's words, which can quote the pull request's own content.
 */
export type PushAnswer =
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "unreached" };

const REMOTE_REJECTED = /! \[remote rejected\]/u;
const GITHUB_CODE = /^remote: (?:error: )?(?<code>GH\d{3})\b/gmu;

export const pushAnswer = (said: string): PushAnswer => {
  if (!REMOTE_REJECTED.test(said)) {
    return { kind: "unreached" };
  }
  const codes = [
    ...new Set(
      [...said.matchAll(GITHUB_CODE)].flatMap((match) =>
        match.groups?.code === undefined ? [] : [match.groups.code]
      )
    ),
  ].slice(0, 3);
  return {
    kind: "refused",
    reason:
      codes.length === 0
        ? "GitHub declined the push"
        : `GitHub declined the push (${codes.join(", ")})`,
  };
};

/** How a pull request of the train is named in a log line, never `#undefined`. */
export const pullRef = (number: number | undefined): string =>
  number === undefined ? "a pull request of this train" : `#${number}`;

export interface Proof {
  /** The result of CI on its prefix: `success`, `failure` or `cancelled`. */
  readonly proved: "success" | "failure" | "cancelled";
  readonly runUrl: string;
  /** The prefix of the train that ends with it, 1-based, and the pull requests ahead of it there. */
  readonly prefix: number;
  readonly ahead: readonly number[];
  /** The head that was rebased. */
  readonly head: string;
  /**
   * The commit main must be on for it to merge: main's tip the train started from for the first,
   * the commit the one before it merged as for the rest.
   */
  readonly base: string;
  /** The pull request as it is now: open, still queued at `head`, its head and its base branch. */
  readonly open: boolean;
  readonly queued: boolean;
  readonly headNow: string;
  readonly baseNow: string;
  /** Main's tip as it is now. */
  readonly mainNow: string;
}

export type Verdict =
  | { readonly kind: "merge" }
  | { readonly kind: "keep"; readonly reason: string }
  | { readonly kind: "bounce"; readonly reason: string };

/** Where a proof ran, as a comment says it: the train's prefix in the Land run. */
const provedAt = (
  proof: Pick<Proof, "ahead" | "base" | "prefix" | "runUrl">
): string => {
  const ahead =
    proof.ahead.length === 0
      ? ""
      : ` behind ${proof.ahead.map((number) => `#${number}`).join(", ")}`;
  return `rebased onto main's ${short(proof.base)}${ahead} (${quoted(prefixLabel(proof.prefix))} of ${proof.runUrl})`;
};

/**
 * The verdict on a proof that did not pass, from the proof alone: what finish says when the pull
 * request cannot be read again to weigh it (afterProof), so it still gets one.
 */
export const failedProof = (
  proof: Pick<Proof, "ahead" | "base" | "prefix" | "runUrl"> & {
    readonly proved: "failure" | "cancelled";
  }
): string =>
  // A job that runs out of time ends cancelled too: proving it again would hold up the queue.
  proof.proved === "cancelled"
    ? `its proof was cancelled or ran out of time, ${provedAt(proof)}. Queue it again once that is understood`
    : `CI failed on it ${provedAt(proof)}. Rebase on main, fix, push, and queue it again`;

/** What to do with a pull request once CI has run on its prefix of the train. */
export const afterProof = (proof: Proof): Verdict => {
  if (!(proof.open && proof.queued && proof.headNow === proof.head)) {
    // A push, a close or a verdict took it out of the queue, or GitHub did not say: no verdict.
    return {
      kind: "keep",
      reason:
        "it is no longer queued by a current approval of the head that was proved, or GitHub did not say; the next pick reads it again",
    };
  }
  if (proof.baseNow !== "main") {
    return {
      kind: "bounce",
      reason: `it now merges into ${quoted(proof.baseNow)}, and the lander lands into \`main\` only`,
    };
  }
  if (proof.proved !== "success") {
    return {
      kind: "bounce",
      reason: failedProof({ ...proof, proved: proof.proved }),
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
const HTTP_STATUS = /HTTP (?<status>\d{3})/u;

/**
 * Whether a refused merge keeps the pull request queued, to be proved again, or bounces it. An
 * answer with no HTTP status never reached GitHub's decision (a dropped connection), so it passes.
 */
export const refusalPasses = (message: string): boolean =>
  PASSING_REFUSAL.test(message) || !HTTP_STATUS.test(message);

/** A refused merge as a verdict says it: a fixed phrase and GitHub's status, nothing it quoted. */
export const mergeRefusal = (message: string): string => {
  const status = HTTP_STATUS.exec(message)?.groups?.status;
  return status === undefined
    ? "GitHub refused the merge"
    : `GitHub refused the merge (HTTP ${status})`;
};

/**
 * What a merge call came to: `merged` once GitHub said so (its answer, or the pull request read as
 * merged after an error), `refused` when it said no, `uncertain` when neither answered.
 */
export type MergeAnswer =
  | { readonly kind: "merged"; readonly sha: string }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "uncertain" };

/**
 * Whether the run says `landed`, which has the README written: only for a merge GitHub confirmed.
 * An uncertain one is said on the pull request, and CI is started on main instead.
 */
export const confirmsLanding = (answer: MergeAnswer): boolean =>
  answer.kind === "merged";

/** One job of the Land run, as the Actions API lists it. */
export interface Job {
  readonly name: string;
  /** `queued`, `in_progress`, `completed`, … */
  readonly status: string;
  /** `success`, `failure`, `cancelled`, `timed_out`, `skipped`, …; null until completed. */
  readonly conclusion: string | null;
}

/**
 * What CI said about one prefix: `unknown` when there is no complete answer, so nothing is decided
 * about that prefix: it neither lands nor bounces.
 */
export type PrefixOutcome = "passed" | "failed" | "cancelled" | "unknown";

const ENDED_EARLY = new Set(["cancelled", "timed_out"]);

/** Every job of a prefix, `prefix-<n> / …`, and its all-green job if listed once. */
const ofPrefix = (jobs: readonly Job[], prefix: number) => {
  const label = `${prefixLabel(prefix)} / `;
  const own = jobs.filter((job) => job.name.startsWith(label));
  const green = own.filter((job) => job.name === `${label}${ALL_GREEN}`);
  return { green: green.length === 1 ? green[0] : undefined, own };
};

/** A failure decided by the jobs listed for a prefix: cancelled when any of them ended early. */
const failedAs = (own: readonly Job[]): "failed" | "cancelled" =>
  own.some((job) => ENDED_EARLY.has(job.conclusion ?? ""))
    ? "cancelled"
    : "failed";

/** What all-green of one prefix says on its own: undefined when it is not a finished answer. */
const greenSays = (
  green: Job | undefined,
  own: readonly Job[]
): PrefixOutcome | undefined => {
  if (green === undefined || green.status !== "completed") {
    return undefined;
  }
  if (green.conclusion === "success") {
    return "passed";
  }
  if (green.conclusion === "failure") {
    return failedAs(own);
  }
  return ENDED_EARLY.has(green.conclusion ?? "") ? "cancelled" : undefined;
};

/** The by-hand job is outside all-green, but reusable-workflow results include it. */
const byHandSays = (own: readonly Job[], prefix: number): PrefixOutcome => {
  const label = `${prefixLabel(prefix)} / ${BY_HAND_CHECK}`;
  const hand = own.filter((job) => job.name === label);
  if (hand.length !== 1 || hand[0]?.status !== "completed") {
    return "unknown";
  }
  const result = hand[0].conclusion;
  if (result === "success") {
    return "passed";
  }
  return ENDED_EARLY.has(result ?? "") ? "cancelled" : "failed";
};

const prefixSays = (jobs: readonly Job[], prefix: number): PrefixOutcome => {
  const { green, own } = ofPrefix(jobs, prefix);
  const hand = byHandSays(own, prefix);
  return hand === "passed" ? (greenSays(green, own) ?? "unknown") : hand;
};

/**
 * Whether CI skipped the ARM64 release rehearsal this prefix asked for: it cannot build both sides
 * when the pins they share changed. The landing says so, since a skipped rehearsal tested nothing.
 */
export const rehearsalSkipped = (
  jobs: readonly Job[],
  prefix: number
): boolean =>
  jobs.some(
    (job) =>
      job.name === `${prefixLabel(prefix)} / arm-release / rehearse` &&
      job.conclusion === "skipped"
  );

/** Each prefix's outcome, and why each one that is unknown is, a line each for the run's log. */
export interface PrefixReading {
  readonly outcomes: readonly PrefixOutcome[];
  readonly unknown: readonly string[];
}

/** A train of one whose all-green cannot be read: any listed failure wins, else the matrix. */
const MATRIX_RESULT = new Map<string, PrefixOutcome>([
  ["cancelled", "cancelled"],
  ["failure", "failed"],
  ["success", "passed"],
]);

const onlyPrefix = (
  jobs: readonly Job[],
  proved: string,
  prefix = 1
): PrefixReading => {
  const { green, own } = ofPrefix(jobs, prefix);
  const hand = byHandSays(own, prefix);
  if (hand === "unknown") {
    return {
      outcomes: ["unknown"],
      unknown: [
        `${prefixLabel(prefix)} / ${BY_HAND_CHECK} is missing or unfinished`,
      ],
    };
  }
  if (hand !== "passed") {
    return agreeing([hand], proved);
  }
  const says = greenSays(green, own);
  if (says !== undefined) {
    return agreeing([says], proved);
  }
  const listedFailure = own.some(
    (job) =>
      job.status === "completed" &&
      job.conclusion !== null &&
      !["success", "skipped", "neutral"].includes(job.conclusion)
  );
  if (listedFailure) {
    return { outcomes: [failedAs(own)], unknown: [] };
  }
  const outcome = MATRIX_RESULT.get(proved);
  return outcome === undefined
    ? {
        outcomes: ["unknown"],
        unknown: [
          `${prefixLabel(prefix)}: ${ALL_GREEN} is not listed and the matrix's result is ${quoted(proved)}`,
        ],
      }
    : { outcomes: [outcome], unknown: [] };
};

/**
 * The prefixes' outcomes, kept only where the matrix's result (`needs.prove.result`: `success` only
 * when every job of every prefix succeeded) agrees: it says success while a prefix did not pass, or
 * says otherwise while every prefix passed, and every prefix is unknown.
 */
const agreeing = (
  outcomes: readonly PrefixOutcome[],
  proved: string
): PrefixReading => {
  const allPassed = outcomes.every((outcome) => outcome === "passed");
  if ((proved === "success") === allPassed) {
    return {
      outcomes,
      unknown: outcomes.flatMap((outcome, index) =>
        outcome === "unknown"
          ? [
              `${prefixLabel(index + 1)}: ${ALL_GREEN} is not listed once, finished, as a success or a failure`,
            ]
          : []
      ),
    };
  }
  return {
    outcomes: outcomes.map((): PrefixOutcome => "unknown"),
    unknown: [
      `the matrix's result is ${quoted(proved)}, but the prefixes' ${ALL_GREEN} say ${outcomes.join(", ")}`,
    ],
  };
};

/**
 * Each prefix's outcome. Prefix n passed only when `prefix-<n> / all-green` is listed once,
 * completed and successful, and the matrix's result agrees; it failed or was cancelled when that
 * job says so; anything else is unknown. A train of one, and only that, may also be settled when
 * its all-green cannot be read: a failure listed for it decides it, else the matrix's result, which
 * is then that one prefix's own.
 */
export const prefixOutcomes = (
  jobs: readonly Job[],
  count: number,
  proved: string
): PrefixReading => {
  if (count === 1) {
    return onlyPrefix(jobs, proved);
  }
  return agreeing(
    Array.from({ length: count }, (_, index) => prefixSays(jobs, index + 1)),
    proved
  );
};

/** What CI said about a batch, its one outcome: one run on all `count`, called `prefix-<count>`. */
export const batchOutcome = (
  jobs: readonly Job[],
  count: number,
  proved: string
): PrefixReading => onlyPrefix(jobs, proved, count);

/**
 * The train the run after one with an unknown prefix takes, and the one taken when it is not known
 * whether the last train had one: a train of one can be settled from the matrix's result alone.
 */
export const TRAIN_WHEN_UNREADABLE = 1;

/**
 * How many pull requests a run's train takes when nothing says otherwise: what its dispatch asked
 * for (`train`), else `most`, which it never passes.
 */
export const trainSize = (
  asked: string | undefined,
  most: number = BATCH_SIZE
): number => {
  const size = Number(asked);
  return Number.isInteger(size) && size >= 1 && size <= most ? size : most;
};

/**
 * The title of the annotation a finish leaves when a prefix of its train was unknown: the next run
 * that has a train reads it, whatever started that run, and takes a train of one. A workflow
 * command's title holds no `:` or `,`.
 */
export const SMALL_TRAIN = "Lander next train of one";

/** The title of the annotation that says main may hold what CI never ran on, and none was started. */
export const UNPROVED_MAIN_TITLE = "Lander left main unproved";

/**
 * The title of the annotation a finish leaves when its batch was red, and after any later train, split
 * or not, while suspects of one are left (Suspect): the next run splits them.
 */
export const SPLIT_TRAIN = "Lander next train split";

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
 * What the latest earlier finish that settled asked of the next train: `small` or `split` when it
 * left that annotation, `default` when it left neither, `unread` when GitHub did not answer or no finish among
 * the runs read back settled.
 */
export type PreviousTrain = "small" | "split" | "default" | "unread";

export const previousTrain = (
  titles: readonly string[] | undefined
): PreviousTrain => {
  if (titles === undefined) {
    return "unread";
  }
  if (titles.includes(SMALL_TRAIN)) {
    return "small";
  }
  return titles.includes(SPLIT_TRAIN) ? "split" : "default";
};

/**
 * The size of this run's train: one after a train with an unknown prefix, or when that is not
 * known (a smaller train is never less safe, only slower), at most SPLIT_SIZE after a red batch,
 * else what the dispatch asked for.
 */
export const nextTrainSize = (
  asked: string | undefined,
  previous: PreviousTrain
): number => {
  if (previous === "small" || previous === "unread") {
    return TRAIN_WHEN_UNREADABLE;
  }
  return trainSize(asked, previous === "split" ? SPLIT_SIZE : BATCH_SIZE);
};

/**
 * A pull request of a red batch, at the head it had there. It stays one until it landed, got a
 * verdict or left the queue; a new head of it is an ordinary one. While one can be proved, a train
 * holds only suspects, so what broke the batch gets into no other. When none can be proved now the
 * rest goes on without them, and when their list cannot be read the front of the queue is split.
 */
export const SuspectSchema = Schema.Struct({
  head: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
  number: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type Suspect = typeof SuspectSchema.Type;

/** The message of a SPLIT_TRAIN annotation: why, for whoever reads the run, then the suspects. */
export const splitNote = (why: string, suspects: readonly Suspect[]): string =>
  `${why}. ${JSON.stringify({ suspects })}`;

const decodeSplitNote = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ suspects: Schema.NonEmptyArray(SuspectSchema) })
  )
);

/** The suspects such a message names; undefined when it is cut off or says anything else. */
export const parseSplitNote = (
  message: string
): readonly Suspect[] | undefined => {
  const start = message.indexOf("{");
  return start === -1
    ? undefined
    : Option.getOrUndefined(decodeSplitNote(message.slice(start)))?.suspects;
};

/**
 * The suspects a pick still has: those queued at the same head, and those it could not read this
 * time (`unread`), which nothing says are out.
 */
export const stillSuspects = (
  before: readonly Suspect[],
  queued: readonly Suspect[],
  unread: ReadonlySet<number>
): readonly Suspect[] =>
  before.filter(
    ({ head, number }) =>
      unread.has(number) ||
      queued.some((each) => each.number === number && each.head === head)
  );

/**
 * The suspects a train leaves: a red batch adds all of its own, and those that landed or got a verdict
 * (`settled`) are none any more. One whose prefix passed but that did not land stays one, so the next
 * train starts with it again and none behind it overtakes it. A split train starts with a suspect
 * alone, which lands or gets its verdict; what repeats a train is what repeats any other: main moved,
 * the time ran out, GitHub refused for now, or CI gave no complete answer (SMALL_TRAIN).
 */
export const suspectsAfter = (
  before: readonly Suspect[],
  redBatch: readonly Suspect[],
  settled: ReadonlySet<number>
): readonly Suspect[] =>
  [...before, ...redBatch].flatMap(({ head, number }) =>
    settled.has(number) ? [] : [{ head, number }]
  );

/** What a pick may make its train from, how it is sized and proved, and what the run says of it. */
export interface TrainSource<T> {
  readonly from: readonly T[];
  readonly asks: PreviousTrain;
  readonly says?: string;
}

/**
 * What a pick tries in turn, until one gives a train: the suspects, then the rest of the queue. When
 * none of the suspects can be proved now (checks still running, say) the rest need not wait for
 * them: without them it is an ordinary train. `suspects` is undefined when no annotation names any,
 * or it could not be read: then the front of the queue is taken as the last train asked.
 */
export const trainSources = <T extends { readonly number: number }>(
  previous: PreviousTrain,
  queued: readonly T[],
  suspects: readonly Suspect[] | undefined
): readonly TrainSource<T>[] => {
  if (suspects === undefined) {
    return [
      {
        asks: previous,
        from: queued,
        ...(previous === "split" && {
          says: "Which pull requests the red batch held could not be read: this train takes the front of the queue",
        }),
      },
    ];
  }
  const numbers = new Set(suspects.map((each) => each.number));
  const held = queued.filter((each) => numbers.has(each.number));
  const rest = {
    asks: previous === "split" ? "default" : previous,
    from: queued.filter((each) => !numbers.has(each.number)),
  } as const;
  if (held.length === 0) {
    return [
      {
        ...rest,
        says:
          suspects.length === 0
            ? "No suspect of a red batch is left in the queue: this train is made as usual"
            : "Whether the suspects of a red batch are still queued is not known this time: the rest of the queue goes on without them",
      },
    ];
  }
  const sources: TrainSource<T>[] = [
    {
      asks: previous,
      from: held,
      says: `Suspects of a red batch: ${held.map((each) => `#${each.number}`).join(", ")}; this train takes only them, and the rest of the queue waits`,
    },
    {
      ...rest,
      says: "None of the suspects can be proved now: the rest of the queue goes on without them",
    },
  ];
  return sources.filter((each) => each.from.length > 0);
};

/** What CI runs on for one entry of the matrix: `ref`, holding the changes made since `onto`. */
export interface ToProve {
  readonly base: string;
  readonly onto: string;
  readonly prefix: number;
  readonly ref: string;
}

/**
 * What a train has CI run on: the whole batch once, or, to split one, each prefix. `tops` are the
 * top commits of its prefixes, in order.
 */
export const toProve = (
  base: string,
  tops: readonly string[],
  split: boolean
): readonly ToProve[] => {
  const each = tops.map((ref, index) => ({
    base,
    onto: tops[index - 1] ?? base,
    prefix: index + 1,
    ref,
  }));
  return split
    ? each
    : each.slice(-1).map((whole) => ({ ...whole, onto: base }));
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
 * What becomes of a batch of `count` that CI ran on once: all of it lands or none, and a red one
 * names no pull request, since which of them broke it is not known.
 */
export const batchVerdict = (
  outcome: PrefixOutcome | undefined,
  count: number
): TrainVerdict => ({ merge: outcome === "passed" ? count : 0 });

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

// finish's time. Every call it makes is to GitHub's API through gh, each ended after
// GH_TIMEOUT_MS; counted at that limit, as if each hung:
//   before any merge  4 calls: delete up to 3 prefix branches, list the run's jobs
//   each merge       12 calls: read the pull request, main's tip, its comments, its writer's access
//                              (4); the merge (1); up to 3 reads of whether it merged (3); its tree
//                              (1); the comment (1); start CI on main, asked again once if refused (2)
//   after the merges 10 calls: the one after them, read as for a merge (4), its verdict re-read
//                              (pull request, comments, access: 3) and said (comment or not: 1),
//                              then is anything queued, and start the lander again (2)
// Not counted: dissolving a GitHub stack made since the pick, after which the time left is asked
// again before that merge; and giving `main` to what was on a landed branch (lander-stack.ts), which
// comes last and only while the time left covers it. A batch is read whole before its first merge, up
// to four calls each; when calls hang, the check before each merge still stops it in time, and CI is
// started on main when that is halfway.
// The job's timeout is 50 minutes: 5 for checkout and install, 4 + 2 × 12 + 10 = 38 calls at their
// limit, so two merges even when every call hangs, and 6 to spare for the README and the job's end; when
// calls answer as they do, in seconds, the whole train fits. The time is measured from the job's
// start: before each merge, one starts only when it and what comes after the merges still fit.
// Those it does not reach are not landed this run, with no verdict: the next run takes them.
/** finish's `timeout-minutes` in land.yml (a test holds them equal). */
export const FINISH_TIMEOUT_MINUTES = 50;
/** What checkout, pnpm and install before the script may take, and what the job's end needs. */
export const SETUP_MINUTES = 5;
export const SPARE_MINUTES = 6;
export const GH_TIMEOUT_MS = 60 * 1000;
export const CALLS_BEFORE_MERGES = 4;
export const CALLS_PER_MERGE = 12;
export const CALLS_AFTER_MERGES = 10;

const MINUTE_MS = 60 * 1000;

/** When finish must be done by, from when its job started (ms since the epoch). */
export const finishDeadline = (startedMs: number): number =>
  startedMs + (FINISH_TIMEOUT_MINUTES - SPARE_MINUTES) * MINUTE_MS;

/** Whether one more merge, with its checks and what follows the merges, fits in the time left. */
export const mayMergeAnother = (nowMs: number, deadlineMs: number): boolean =>
  deadlineMs - nowMs >= (CALLS_PER_MERGE + CALLS_AFTER_MERGES) * GH_TIMEOUT_MS;
