// The lander: lands queued pull requests in trains, in GitHub Actions (.github/workflows/land.yml),
// so main only ever moves to a tree CI passed on. What is queued is read from comments, which are
// only added (lander-queue.ts): a writer's `Queued to land at <head>.`, never edited, queues that
// exact head until the lander's verdict on it, `Not landed at <head>: …`, follows, or until it lapses
// (QUEUE_WINDOW_DAYS). The `land` label only lists where to look; nothing takes it off, so a pick
// reads only open pull requests active inside that window, at most MOST_READ (toRead).
//   node scripts/lander.ts pick     up to BATCH_SIZE of the oldest ready pull requests (one after a
//                                   train CI gave no complete answer on, or when that is not known;
//                                   after a red one at most SPLIT_SIZE, and only of its own, until
//                                   each landed, got a verdict or left the queue), stacked onto main's
//                                   tip in queue order, each rebased onto the one before and pushed
//                                   to land-queue/train-<run>-<n> as it joins, for CI to prove:
//                                   once, all together, or, to split a red batch, each prefix in
//                                   parallel; the train goes to $GITHUB_OUTPUT
//   node scripts/lander.ts finish   after CI: reads all-green from this run and merges, in order,
//                                   while the time left covers one more, each with GitHub's rebase
//                                   pinned to its proved head and only while main is the commit the
//                                   one before left it on. A green batch lands whole, once every one
//                                   of it is read again as still queued; a red one lands nothing,
//                                   gives no verdict, and has the next runs split it, its pull
//                                   requests named in an annotation. Of prefixes, those of the
//                                   longest that passed with every shorter one land, and the one
//                                   whose prefix failed after them gets its verdict
// A pull request in a GitHub stack is taken out of it (lander-stack.ts): by pick before CI, and by
// finish, before its last look at main, when it was put in one since. Once one landed, finish gives `main` to
// the pull requests opened on its branch and comments the rebase each needs.
// Every verdict, whatever found it, goes out only once the pull request and its queue entry, read
// again, still say so; a verdict that cannot be posted, or whose pull request cannot be read again,
// is left as an annotation of the run, which the next picks read (lander-runs.ts), and the run
// fails so it shows. No code of a pull request runs here: the rebase happens in a throwaway
// worktree with hooks off, and CI runs it read-only. The decisions are pure, in lander-queue.ts and
// lander-decision.ts.
import { appendFileSync, readFileSync } from "node:fs";

import { Schema } from "effect";

import { PINS, short } from "./land-decision.ts";
import type {
  Job,
  MergeAnswer,
  TrainSource,
  TrainVerdict,
  PreviousTrain,
  Suspect,
} from "./lander-decision.ts";
import {
  afterConflict,
  afterProof,
  batchOutcome,
  batchVerdict,
  breaker,
  failedProof,
  finishDeadline,
  mayMergeAnother,
  mergeRefusal,
  nextTrainSize,
  prefixLabel,
  prefixOutcomes,
  rehearsalSkipped,
  pullRef,
  pushAnswer,
  QUEUE_BRANCHES,
  refusalPasses,
  SMALL_TRAIN,
  splitNote,
  SPLIT_SIZE,
  SPLIT_TRAIN,
  stillSuspects,
  suspectsAfter,
  SuspectSchema,
  UNPROVED_MAIN_TITLE,
  takeTrain,
  toProve,
  trainBranch,
  trainSources,
  trainVerdict,
  wantsSmallTrain,
} from "./lander-decision.ts";
import {
  api,
  apiAfterRateLimit,
  attemptApi,
  commandText,
  currentRateLimitPause,
  firstLine,
  git,
  given,
  lines,
  measurePhase,
  measurePhaseAsync,
  output,
  reportRequestCounts,
  reportDiagnosticLine,
  recordCandidateRead,
  rateLimitResetAt,
  repo,
  run,
  runAfterRateLimit,
  SHA,
  throwIfRateLimited,
} from "./lander-io.ts";
import type { RateLimitPauseError, RestRequestTerm } from "./lander-io.ts";
import { parsePullReadPage, pullReadQuery } from "./lander-query.ts";
import type { PullRead, ReadCheck } from "./lander-query.ts";
import type { NotedVerdict, Queued, Reread } from "./lander-queue.ts";
import {
  ACTIONS_LOGIN,
  LABEL,
  queueEntry,
  queueOrder,
  QUEUE_WINDOW_DAYS,
  quoted,
  readiness,
  toRead,
  UNMATCHED_TITLE,
  VERDICT_TITLE,
  verdictComment,
  verdictNote,
  verdictRecord,
  verdictStep,
  windowStart,
} from "./lander-queue.ts";
import {
  checksReason,
  isRefused,
  named,
  rebase,
  refusedReason,
} from "./lander-rebase.ts";
import type { Refused } from "./lander-rebase.ts";
import {
  earlierRuns,
  LANDING_TITLE,
  landingNoteMessage,
  landingRetrySince,
} from "./lander-runs.ts";
import type { LandingNote } from "./lander-runs.ts";
import { dissolve, retargetAbove } from "./lander-stack.ts";
import type { Landed } from "./lander-stack.ts";

/** What gh said about a failed call: its own `gh:` line, not the command it ran. */
const ghSaid = (message: string): string => {
  const said = lines(message).filter((line) => line.trim() !== "");
  return said.findLast((line) => line.startsWith("gh:")) ?? said.at(-1) ?? "";
};

const comment = (
  number: number,
  body: string,
  term: RestRequestTerm = "other"
): boolean =>
  attemptApi(
    [`repos/${repo()}/issues/${number}/comments`, "-f", `body=${body}`],
    { firstPage: term }
  );

const ListedSchema = Schema.Struct({
  number: Schema.Int,
  state: Schema.String,
  updatedAt: Schema.String,
});
const decodeListed = Schema.decodeUnknownSync(
  Schema.fromJsonString(ListedSchema)
);

/** The window's start for this run: approvals before it have lapsed (queueEntry). */
const OLDEST = windowStart(Date.now());

/**
 * The labelled pull requests this run reads (toRead): open, active inside the window, the least
 * recently active first, at most MOST_READ. GitHub lists only those active since the window began.
 */
const listedNumbers = (): readonly number[] => {
  const { read, unread } = toRead(
    lines(
      api([
        "--paginate",
        `repos/${repo()}/issues?labels=${LABEL}&state=open&sort=updated&direction=asc&since=${OLDEST}&per_page=100`,
        "--jq",
        ".[] | select(.pull_request != null) | {number, state, updatedAt: .updated_at}",
      ])
    ).map((line) => decodeListed(line)),
    OLDEST
  );
  if (unread > 0) {
    console.log(
      `${unread} more listed pull requests are read by a later run: one reads at most ${read.length}`
    );
  }
  return read;
};

const CommentSchema = Schema.Struct({
  at: Schema.String,
  body: Schema.String,
  by: Schema.String,
  id: Schema.Int,
  updatedAt: Schema.String,
});
const decodeComment = Schema.decodeUnknownSync(
  Schema.fromJsonString(CommentSchema)
);

/** What GitHub says someone may do in the repository; undefined when it did not answer. */
const permissionOf = (
  login: string,
  term: RestRequestTerm = "other"
): string | undefined => {
  if (!/^[\w-]+(?:\[bot\])?$/u.test(login)) {
    return "none";
  }
  try {
    return api(
      [
        `repos/${repo()}/collaborators/${login}/permission`,
        "--jq",
        ".permission",
      ],
      { firstPage: term }
    );
  } catch (error) {
    throwIfRateLimited();
    // Someone GitHub does not know as a collaborator; anything else (a rate limit, a 5xx) is no
    // answer, and the pull request waits for one.
    return error instanceof Error && /HTTP 404/u.test(error.message)
      ? "none"
      : undefined;
  }
};

// One lookup per login per pick: anyone can post comments, and each lookup spends the token's
// hourly allowance. finish asks again before each merge (permissionOf), since access can be taken
// away while a train is proved.
const permissions = new Map<string, string | undefined>();
const cachedPermission = (login: string): string | undefined => {
  if (!permissions.has(login)) {
    permissions.set(login, permissionOf(login, "U"));
  }
  return permissions.get(login);
};

type Permission = (login: string) => string | undefined;

// Only these can hold write access; anyone else's comment is passed over without a lookup.
const MAY_WRITE = '["OWNER", "MEMBER", "COLLABORATOR"]';

const CandidatePullSchema = Schema.Struct({
  baseRefName: Schema.optional(Schema.String),
  headRefOid: Schema.String,
  isDraft: Schema.Boolean,
  state: Schema.String,
});
const decodeCandidatePull = Schema.decodeUnknownSync(
  Schema.fromJsonString(CandidatePullSchema)
);

const CheckRunReadSchema = Schema.Struct({
  completedAt: Schema.NullOr(Schema.String),
  conclusion: Schema.NullOr(Schema.String),
  name: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  status: Schema.String,
});
const decodeCheckRunRead = Schema.decodeUnknownSync(
  Schema.fromJsonString(CheckRunReadSchema)
);

const CommitStatusReadSchema = Schema.Struct({
  context: Schema.String,
  state: Schema.String,
});
const decodeCommitStatusRead = Schema.decodeUnknownSync(
  Schema.fromJsonString(CommitStatusReadSchema)
);

/** Every check-run attempt and commit status on a head, through GitHub's paginated REST API. */
const readStatusChecks = (
  head: string,
  firstPageTerm: RestRequestTerm = "K",
  subsequentPageTerm: RestRequestTerm = firstPageTerm
): ReadCheck[] => {
  const accounting = {
    firstPage: firstPageTerm,
    subsequentPages: subsequentPageTerm,
  };
  const checkRuns = lines(
    api(
      [
        "--paginate",
        `repos/${repo()}/commits/${head}/check-runs?filter=all&per_page=100`,
        "--jq",
        ".check_runs[] | {name, status, conclusion, startedAt: .started_at, completedAt: .completed_at}",
      ],
      accounting
    )
  ).map((line) => {
    const check = decodeCheckRunRead(line);
    return {
      completedAt: check.completedAt ?? undefined,
      conclusion: check.conclusion?.toUpperCase(),
      name: check.name,
      startedAt: check.startedAt ?? undefined,
      status: check.status.toUpperCase(),
    };
  });
  const statuses = lines(
    api(
      [
        "--paginate",
        `repos/${repo()}/commits/${head}/statuses?per_page=100`,
        "--jq",
        ".[] | {context, state}",
      ],
      accounting
    )
  ).map((line) => {
    const status = decodeCommitStatusRead(line);
    return { context: status.context, state: status.state.toUpperCase() };
  });
  return [...checkRuns, ...statuses];
};

interface PickQueue {
  readonly currentByNumber: Map<number, Reread>;
  readonly unreadable: number;
  readonly queued: {
    readonly entry: Queued;
    readonly number: number;
    readonly queuedAt: string;
  }[];
}

/** Queued or not, this pick could not tell: a suspect among them stays one. */
const unreadPulls = new Set<number>();

const reportUnreadableQueue = (number: number, reason: string): void => {
  unreadPulls.add(number);
  reportDiagnosticLine(
    `lander passed over #${number} (queue state unreadable: ${reason}); the next pick reads it again`
  );
};

const listedPulls = (): readonly PullRead[] => {
  const query = pullReadQuery(repo());
  const pulls: PullRead[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  while (true) {
    const page = parsePullReadPage(
      api([
        "graphql",
        "-f",
        `query=${query}`,
        ...(cursor === undefined ? [] : ["-f", `endCursor=${cursor}`]),
      ])
    );
    // Pull requests are ordered by update time descending, so later pages are older too.
    const outsideWindow = page.pulls.some((pull) => pull.updatedAt < OLDEST);
    pulls.push(...page.pulls.filter((pull) => pull.updatedAt >= OLDEST));
    if (outsideWindow || !page.hasNextPage) {
      break;
    }
    if (
      page.endCursor === null ||
      page.endCursor.length === 0 ||
      seenCursors.has(page.endCursor)
    ) {
      throw new Error(
        "GitHub returned another pull request page without an advancing cursor"
      );
    }
    seenCursors.add(page.endCursor);
    cursor = page.endCursor;
  }

  const { read, unread } = toRead(
    pulls.map(({ number, state, updatedAt }) => ({
      number,
      state: state.toLowerCase(),
      updatedAt,
    })),
    OLDEST
  );
  if (unread > 0) {
    console.log(
      `${unread} more listed pull requests are read by a later run: one reads at most ${read.length}`
    );
    for (const { number } of pulls) {
      if (!read.includes(number)) {
        unreadPulls.add(number);
      }
    }
  }
  const pullsByNumber = new Map<number, PullRead>(
    pulls.map((pull): [number, PullRead] => [pull.number, pull])
  );
  return read
    .flatMap((number) => {
      const pull = pullsByNumber.get(number);
      return pull === undefined ? [] : [pull];
    })
    .map((pull) =>
      pull.statusChecksHaveNextPage
        ? { ...pull, statusCheckRollup: readStatusChecks(pull.headRefOid) }
        : pull
    );
};

const pickQueue = (pulls: readonly PullRead[]): PickQueue => {
  const currentByNumber = new Map<number, Reread>();
  const queued: PickQueue["queued"] = [];
  let unreadable = 0;
  for (const pull of pulls) {
    const { number } = pull;
    const entry = pull.commentsHavePrevious
      ? entryOf(number)
      : queueEntry(
          pull.comments,
          noted.get(number) ?? [],
          cachedPermission,
          OLDEST
        );
    const current: Reread = {
      candidate: {
        base: pull.baseRefName,
        checks: pull.statusCheckRollup,
        head: pull.headRefOid,
        isDraft: pull.isDraft,
        queued: entry,
      },
      open: pull.state === "OPEN",
    };
    currentByNumber.set(number, current);
    if (entry.kind === "unknown") {
      unreadable += 1;
      reportUnreadableQueue(number, entry.reason);
      continue;
    }
    if (entry.kind === "none") {
      console.log(`#${number} is listed but not queued`);
      continue;
    }
    queued.push({
      entry,
      number,
      queuedAt: entry.kind === "approved" ? entry.at : "",
    });
  }
  return { currentByNumber, queued: queueOrder(queued), unreadable };
};

/** The verdicts earlier runs left as annotations, read once by pick; finish needs none. */
let noted: ReadonlyMap<number, readonly NotedVerdict[]> = new Map();
let verdictReads: ReadonlyMap<number, Reread> = new Map();

/**
 * A pull request's queue entry: its approvals and verdicts. An approval or a writer's verdict is
 * read only from someone who may write; the lander's verdicts from GitHub Actions' login.
 */
const entryOf = (
  number: number,
  permission: Permission = cachedPermission
): Queued => {
  try {
    const comments = lines(
      api(
        [
          "--paginate",
          `repos/${repo()}/issues/${number}/comments?per_page=100`,
          "--jq",
          `.[] | select(((.body | startswith("Queued to land at ")) or (.body | startswith("Not landed at "))) and ((.author_association as $a | ${MAY_WRITE} | index($a)) or .user.login == "${ACTIONS_LOGIN}")) | {id, at: .created_at, updatedAt: .updated_at, body: .body, by: (.user.login // "")}`,
        ],
        { firstPage: "C" }
      )
    ).map((line) => decodeComment(line));
    return queueEntry(comments, noted.get(number) ?? [], permission, OLDEST);
  } catch (error) {
    throwIfRateLimited();
    console.log(
      `#${number}: reading its queue entry failed: ${firstLine(String(error))}`
    );
    return { kind: "unknown", reason: "queue comments could not be read" };
  }
};

/** A listed pull request as it is now: its checks, head, base and queue entry. */
const candidateOf = (
  number: number,
  queued: Queued,
  firstPageTerm: RestRequestTerm = "K"
): Reread => {
  const pull = decodeCandidatePull(
    run("gh", [
      "pr",
      "view",
      String(number),
      "--json",
      // `mergeable` is not used: GitHub works out whether it can merge and rebase one only once it is
      // asked, and refusedByGitHub reads that when the train is stacked.
      "baseRefName,headRefOid,isDraft,state,mergeable",
    ])
  );
  return {
    candidate: {
      base: pull.baseRefName ?? "",
      checks: readStatusChecks(pull.headRefOid, firstPageTerm, "K"),
      head: pull.headRefOid,
      isDraft: pull.isDraft,
      queued,
    },
    open: pull.state === "OPEN",
  };
};

interface Prepared extends Reread {
  readonly staleRef?: string;
}

interface RecheckedQueue {
  readonly currentByNumber: Map<number, Prepared>;
  readonly queued: PickQueue["queued"];
}

/** Recheck the writer as well as the comment. A cancellation or a new push ends the old approval. */
const rereadCandidate = (number: number): Reread | undefined => {
  const entry = entryOf(number, (login) => permissionOf(login, "V"));
  if (entry.kind === "unknown") {
    reportUnreadableQueue(number, entry.reason);
    return undefined;
  }
  if (entry.kind === "none") {
    console.log(`#${number} is no longer queued`);
    return undefined;
  }
  recordCandidateRead();
  try {
    return measurePhase("pick", "candidate-reread", () =>
      candidateOf(number, entry, "N")
    );
  } catch {
    throwIfRateLimited();
    reportUnreadableQueue(number, "pull request or checks could not be read");
    return undefined;
  }
};

const pullHead = (number: number): string => `refs/pull/${number}/head`;

/** One look before the API reads. If it fails, only a matching fetch at stack time can proceed. */
const advertisedHeads = (
  candidates: PickQueue["queued"]
): ReadonlyMap<string, string> => {
  const heads = new Map<string, string>();
  try {
    const refs = candidates.map(({ number }) => pullHead(number));
    for (const line of lines(git(["ls-remote", "--refs", "origin", ...refs]))) {
      const [sha, ref] = line.split("\t");
      if (ref !== undefined && sha !== undefined && SHA.test(sha)) {
        heads.set(ref, sha);
      }
    }
  } catch {
    throwIfRateLimited();
    reportDiagnosticLine(
      "Could not list pull refs. Only matching pull refs can join this train."
    );
  }
  return heads;
};

/**
 * A force push can leave the pull ref behind the API. Before any writes, check the queue and
 * eligibility again on disagreement. Only that same stale ref may use the fallback at stack time.
 */
const prepareCandidate = (
  number: number,
  advertised: string | undefined
): Prepared | undefined => {
  const current = rereadCandidate(number);
  if (current?.open !== true) {
    return undefined;
  }
  const { head, queued } = current.candidate;
  if (readiness(current.candidate).kind !== "ready") {
    return current;
  }
  if (queued.kind !== "approved" || !SHA.test(head)) {
    return undefined;
  }
  if (advertised === undefined || advertised === head) {
    return current;
  }
  const fresh = rereadCandidate(number);
  if (fresh?.open !== true) {
    return undefined;
  }
  if (fresh.candidate.head !== head) {
    console.log(`#${number} waits: its head moved since it was read`);
    return undefined;
  }
  const approval = fresh.candidate.queued;
  if (
    approval.kind !== "approved" ||
    approval.at !== queued.at ||
    approval.by !== queued.by ||
    readiness(fresh.candidate).kind !== "ready"
  ) {
    unreadPulls.add(number);
    console.log(`#${number} waits: its approval or readiness changed`);
    return undefined;
  }
  return { ...fresh, staleRef: advertised };
};

/** Finish any extra reads for stale refs before a rate limit could interrupt a train push. */
const recheckCandidates = (candidates: PickQueue["queued"]): RecheckedQueue => {
  const currentByNumber = new Map<number, Prepared>();
  const queued: PickQueue["queued"] = [];
  const heads = advertisedHeads(candidates);
  for (const { number } of candidates) {
    const current = prepareCandidate(number, heads.get(pullHead(number)));
    if (current === undefined || current.candidate.queued.kind !== "approved") {
      continue;
    }
    const entry = current.candidate.queued;
    currentByNumber.set(number, current);
    queued.push({ entry, number, queuedAt: entry.at });
  }
  return { currentByNumber, queued };
};

/** Whether anything this run had to say went to an annotation: the run then fails, so it shows. */
let unsaid = false;
const unsaidNotes: { readonly title: string; readonly message: string }[] = [];
const runErrors: { readonly title: string; readonly message: string }[] = [];

/** Leaves what could not be said on the pull request as an error annotation, and fails the run. */
const unsaidNote = (title: string, message: string): void => {
  unsaid = true;
  unsaidNotes.push({ message, title });
};

/** The suspects of red batches this run knows of: pick hands them to finish with the train. */
let suspects: readonly Suspect[] = [];
/** What landed or got a verdict in this run, and so is no suspect any more. */
const settled = new Set<number>();
/** Why finish leaves those it still has to the next train; pick leaves none. */
let splitWhy: string | undefined;

/**
 * Gives a pull request its verdict on `head`, once it is read again (verdictStep): as a comment,
 * else as an annotation of this run that the next picks read. A read that failed notes it as an
 * annotation, never drops it.
 */
const verdict = (
  number: number,
  head: string,
  reason: string,
  byReadiness = false
): void => {
  let now = verdictReads.get(number);
  if (now === undefined) {
    try {
      now = candidateOf(number, entryOf(number, permissionOf));
    } catch (error) {
      throwIfRateLimited();
      console.log(
        `#${number}: reading it again before its verdict failed, so the verdict is left as an annotation: ${firstLine(String(error))}`
      );
    }
  }
  const step = verdictStep({ byReadiness, head, reason }, now);
  if (step.kind === "drop") {
    console.log(
      `#${number}: no verdict, since it changed once read again; the next run reads it: ${reason}`
    );
    return;
  }
  const record = verdictRecord(
    step.kind === "post" && comment(number, verdictComment(head, step.reason))
  );
  if (record === "annotation") {
    unsaidNote(VERDICT_TITLE, verdictNote(number, head, step.reason));
  }
  settled.add(number);
  console.log(
    `#${number} is not landed at ${short(head)} (said as ${record === "comment" ? "a comment" : "an annotation of this run"}): ${step.reason}`
  );
};

/** One pull request of a train: its proved head, and the top commit and tree of its prefix. */
const TrainPullSchema = Schema.Struct({
  head: Schema.String,
  number: Schema.Int,
  rebased: Schema.String,
  tree: Schema.String,
});
type TrainPull = typeof TrainPullSchema.Type;

/** What pick hands finish: main's tip the train starts from, and its pull requests in order. */
const Train = Schema.Struct({
  base: Schema.String,
  pulls: Schema.Array(TrainPullSchema),
  /** Whether CI ran on each prefix, to split a red batch, and not once on all of them. */
  split: Schema.optional(Schema.Boolean),
  /** The suspects of red batches, in this train or not; finish leaves those not settled to the next. */
  suspects: Schema.optional(Schema.Array(SuspectSchema)),
});
const decodeTrain = Schema.decodeUnknownSync(Schema.fromJsonString(Train));

/** What stacking a pull request onto the train needs: main's tip, the train so far, and this run. */
interface Stacking {
  readonly base: string;
  readonly ahead: readonly TrainPull[];
  readonly runId: string;
  /** The GitHub stack each listed pull request was in when the queue was read. */
  readonly stacks: ReadonlyMap<number, number>;
}

const behind = (ahead: readonly TrainPull[]): string =>
  ahead.length === 0
    ? ""
    : ` with ${ahead.map((each) => `#${each.number}`).join(", ")} ahead of it in this train`;

/**
 * A pull request that does not go onto the train so far: its verdict comes when it does not go onto
 * main itself, and otherwise it waits for those ahead of it to land or not.
 */
const conflicted = (
  number: number,
  head: string,
  { ahead, base }: Stacking,
  refused: Refused
): void => {
  const withMain = ahead.length === 0 ? refused : rebase(head, base);
  const own = isRefused(withMain) ? withMain : undefined;
  const after = afterConflict(
    ahead.length,
    own === undefined ? "clean" : "conflict"
  );
  if (after === "wait" || own === undefined) {
    console.log(
      `#${number} waits: it does not go onto main's ${short(base)}${behind(ahead)} (${refused.files.map(quoted).join(", ")}), and nothing of that is so on main alone; whether those land decides it`
    );
    return;
  }
  verdict(number, head, refusedReason(own, base));
};

/**
 * Pushes a prefix's top commit to its branch for CI. A push GitHub declined is about the commits
 * this pull request adds (those ahead of it were pushed already), so it gets a verdict naming
 * GitHub's codes only; one that never reached GitHub is passed over until the next run.
 */
const pushed = (
  number: number,
  head: string,
  commit: string,
  branch: string
): boolean => {
  try {
    git([
      "push",
      "--quiet",
      "--force",
      "origin",
      `${commit}:refs/heads/${branch}`,
    ]);
    return true;
  } catch (error) {
    throwIfRateLimited();
    const answer = pushAnswer(
      error instanceof Error ? error.message : String(error)
    );
    if (answer.kind === "refused") {
      verdict(
        number,
        head,
        `${answer.reason} of it rebased onto main: fix what that names, push, and queue it again`
      );
    } else {
      console.log(
        `#${number} is passed over this time: pushing it for CI did not reach GitHub`
      );
    }
    return false;
  }
};

/**
 * Takes a pull request out of its GitHub stack, whose merge would be refused; whether it is out. A
 * refusal is its verdict, and with no clear answer it waits for the next run.
 */
const unstacked = (
  number: number,
  head: string,
  stack: number | null
): boolean => {
  if (stack === null) {
    return true;
  }
  const dissolved = dissolve(number, stack);
  if (dissolved.kind === "gone") {
    console.log(`#${number}: GitHub's stack ${stack} is dissolved`);
    return true;
  }
  if (dissolved.kind === "refused") {
    verdict(number, head, dissolved.reason);
  } else {
    console.log(
      `#${number} waits: GitHub did not dissolve its stack ${stack} this time`
    );
  }
  return false;
};

/**
 * Whether GitHub says it cannot rebase this head onto main. It then refuses the merge (HTTP 405),
 * after CI and with the rest of the train behind it, also where git replays the same commits without
 * a conflict and GitHub itself calls the branch mergeable: a single commit on an old main has met
 * that, for no reason GitHub gives. No answer, or one still being worked out, refuses nobody.
 */
const refusedByGitHub = (number: number, head: string): boolean => {
  try {
    return (
      firstLine(
        api([
          `repos/${repo()}/pulls/${number}`,
          "--jq",
          String.raw`"\(.head.sha) \(.rebaseable)"`,
        ])
      ) === `${head} false`
    );
  } catch {
    throwIfRateLimited();
    return false;
  }
};

/** Stacks one ready pull request onto the train so far and pushes its prefix; what joined, or undefined. */
const stack = (
  number: number,
  head: string,
  stacking: Stacking
): TrainPull | undefined => {
  const { ahead, base, runId, stacks } = stacking;
  const onto = ahead.at(-1)?.rebased ?? base;
  const rebased = rebase(head, onto);
  if (isRefused(rebased)) {
    conflicted(number, head, stacking, rebased);
    return undefined;
  }
  if (rebased.kind === "workflows") {
    verdict(
      number,
      head,
      `it changes GitHub workflows${named(rebased.files)}, which the lander's token can neither push nor merge: the maintainer merges it`
    );
    return undefined;
  }
  if (rebased.kind === "pins") {
    const what =
      rebased.files.length === 0
        ? `its ${quoted(PINS)} is gone or cannot be read`
        : `it adds or changes a pin in ${quoted(PINS)}${named(rebased.files)}`;
    verdict(
      number,
      head,
      `${what}, which the lander does not land: send its number and head for an independent read and merge it by hand`
    );
    return undefined;
  }
  if (rebased.kind === "checks") {
    verdict(
      number,
      head,
      `${checksReason(rebased)}: send its number and head for an independent read and merge it by hand`
    );
    return undefined;
  }
  if (rebased.kind === "empty") {
    if (ahead.length === 0) {
      verdict(
        number,
        head,
        `every change of it is already on main's ${short(base)}`
      );
    } else {
      // Its changes are in the pull requests ahead of it: whether they land decides what it adds.
      console.log(
        `#${number} waits: it adds nothing to main's ${short(base)}${behind(ahead)}`
      );
    }
    return undefined;
  }
  // Before CI, so a stack that cannot be dissolved costs no proof.
  if (!unstacked(number, head, stacks.get(number) ?? null)) {
    return undefined;
  }
  // GitHub judges against main as it is: one that fits only behind those ahead of it, by git's word
  // too, is no worse for that.
  if (
    refusedByGitHub(number, head) &&
    (ahead.length === 0 || rebase(head, base).kind === "rebased")
  ) {
    verdict(
      number,
      head,
      `GitHub cannot rebase it onto main, though git can, and would refuse the merge after CI: rebase it on main's ${short(base)} yourself, push, and queue it again`
    );
    return undefined;
  }
  const prefix = ahead.length + 1;
  if (!pushed(number, head, rebased.commit, trainBranch(runId, prefix))) {
    return undefined;
  }
  console.log(
    `#${number}: ${short(head)} rebased onto main's ${short(base)}${behind(ahead)} as ${short(rebased.commit)}, ${prefixLabel(prefix)}`
  );
  return { head, number, rebased: rebased.commit, tree: rebased.tree };
};

const fetchHead = (source: string): string | undefined => {
  try {
    git([
      "fetch",
      "--quiet",
      "--no-tags",
      "origin",
      `+${source}:refs/land/head`,
    ]);
    return git(["rev-parse", "--verify", "refs/land/head^{commit}"]);
  } catch {
    throwIfRateLimited();
    return undefined;
  }
};

/** Check for movement immediately before stacking. Never fetch a branch supplied by a PR. */
const haveHead = (
  number: number,
  head: string,
  staleRef: string | undefined
): boolean => {
  const fetched = fetchHead(pullHead(number));
  if (fetched === head) {
    return true;
  }
  const difference = `#${number} pull ref ${fetched ?? "unavailable"}, queued head ${head}`;
  if (
    fetched !== undefined &&
    fetched === staleRef &&
    fetchHead(head) === head
  ) {
    reportDiagnosticLine(
      `${difference}. Fetched the exact commit from origin.`
    );
    return true;
  }
  const reason =
    fetched !== undefined && fetched !== staleRef
      ? "The ref moved or could not be confirmed before stacking."
      : "Git could not fetch the confirmed commit.";
  const message = `${difference}. ${reason} The next pick retries while the ${QUEUE_WINDOW_DAYS}-day approval lasts. Check the pushed commit before queuing again.`;
  console.log(
    `::warning title=Lander head unavailable::${commandText(message)}`
  );
  reportDiagnosticLine(message);
  return false;
};

/** Reads one queued pull request and stacks it onto the train if it is ready; what joined. */
const tryOne = (
  number: number,
  current: Prepared,
  stacking: Stacking
): TrainPull | undefined => {
  const { candidate } = current;
  const ready = readiness(candidate);
  if (ready.kind === "skip") {
    console.log(`#${number} is listed but not queued at its head`);
    return undefined;
  }
  if (ready.kind === "wait") {
    console.log(`#${number} waits: ${ready.reason}`);
    return undefined;
  }
  if (ready.kind === "bounce") {
    verdict(number, candidate.head, ready.reason, true);
    return undefined;
  }
  if (!haveHead(number, candidate.head, current.staleRef)) {
    return undefined;
  }
  return stack(number, candidate.head, stacking);
};

/** Starts the lander again while pull requests are listed; one waiting run is all GitHub keeps. */
const again = (): void => {
  if (currentRateLimitPause() !== undefined) {
    return;
  }
  try {
    if (listedNumbers().length > 0) {
      attemptApi([
        "-X",
        "POST",
        `repos/${repo()}/actions/workflows/land.yml/dispatches`,
        "-f",
        "ref=main",
      ]);
    }
  } catch (error) {
    throwIfRateLimited();
    // The schedule and the next CI run start the lander anyway.
    console.log(
      `Starting the lander again failed: ${firstLine(String(error))}`
    );
  }
};

const fetchMain = (): string => {
  git([
    "fetch",
    "--quiet",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
  ]);
  return git(["rev-parse", "origin/main"]);
};

/** The commit whose workflows this run has; none outside GitHub Actions. */
const startedFrom = (): string | undefined => {
  const started = process.env.GITHUB_SHA ?? "";
  return SHA.test(started) ? started : undefined;
};

/**
 * Whether a commit of main has the workflows this run started from. The proof runs this run's own
 * ci.yml, while pick reads main as it is now: when a change to .github/ landed in between, the
 * next run, which starts from the new main, proves instead.
 */
const hasOwnWorkflows = (commit: string): boolean => {
  const started = startedFrom();
  return (
    started === undefined ||
    git(["diff", "--name-only", started, commit, "--", ".github"]) === ""
  );
};

const workflowsCurrent = (): boolean =>
  startedFrom() === undefined || hasOwnWorkflows(fetchMain());

/**
 * Main as it is after the queue was read, so the train starts from its newest tip; none when its
 * workflows are no longer this run's. A workflow merged meanwhile comes with scripts of its own,
 * which this run's older one would run without what they need, and leave a check out in silence.
 */
const trainBase = (): string | undefined => {
  const base = fetchMain();
  return hasOwnWorkflows(base) ? base : undefined;
};

/**
 * The branches earlier runs left under land-queue/: a run's finish deletes its own, but a cancelled
 * run never reaches it. Only one Land run goes at a time, so none of them is in use.
 */
const clearQueueBranches = (): void => {
  try {
    const left = lines(
      git(["ls-remote", "--heads", "origin", `refs/heads/${QUEUE_BRANCHES}*`])
    )
      .map((line) => line.split("\t")[1] ?? "")
      .filter((ref) => ref.startsWith(`refs/heads/${QUEUE_BRANCHES}`));
    if (left.length > 0) {
      git(["push", "--quiet", "origin", "--delete", ...left]);
    }
  } catch (error) {
    console.log(
      `Clearing old queue branches failed: ${firstLine(String(error))}`
    );
  }
};

const WorkflowRunEventSchema = Schema.Struct({
  workflow_run: Schema.Struct({
    id: Schema.optional(Schema.Int),
    run_attempt: Schema.optional(Schema.Int),
    pull_requests: Schema.optional(
      Schema.NullOr(Schema.Array(Schema.Struct({ number: Schema.Int })))
    ),
  }),
});
const decodeWorkflowRunEvent = Schema.decodeUnknownSync(
  Schema.fromJsonString(WorkflowRunEventSchema)
);

type WorkflowRunSource = typeof WorkflowRunEventSchema.Type.workflow_run;

const workflowRunSource = (): WorkflowRunSource | undefined => {
  if (process.env.GITHUB_EVENT_NAME !== "workflow_run") {
    return undefined;
  }
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (eventPath === undefined) {
    return undefined;
  }
  try {
    return decodeWorkflowRunEvent(readFileSync(eventPath, "utf-8"))
      .workflow_run;
  } catch {
    return undefined;
  }
};

/** One small run-list read distinguishes an already handled workflow_run from useful new work. */
const duplicateWorkflowRun = (source: WorkflowRunSource): boolean => {
  const title = `Land ${source.id} attempt ${source.run_attempt}`;
  return (
    lines(
      api(
        [
          `repos/${repo()}/actions/workflows/land.yml/runs?branch=main&per_page=100&event=workflow_run&status=completed`,
          "--jq",
          `.workflow_runs[] | select(.display_title == ${JSON.stringify(title)}) | .id`,
        ],
        { firstPage: "D" }
      )
    ).length > 0
  );
};

const landingCommentExists = (
  landing: LandingNote,
  term: RestRequestTerm
): boolean =>
  lines(
    api(
      [
        "--paginate",
        `repos/${repo()}/issues/${landing.number}/comments?per_page=100`,
        "--jq",
        `.[] | select(.user.login == "${ACTIONS_LOGIN}" and (.body | startswith("Landed as ${landing.sha}"))) | .id`,
      ],
      { firstPage: term }
    )
  ).length > 0;

const landingComment = (landing: LandingNote): string =>
  `Landed as ${landing.sha}: CI passed on it${(landing.together ?? []).length === 0 ? "" : ` in one run with ${(landing.together ?? []).map((number) => `#${number}`).join(", ")},`} rebased onto main's ${short(landing.base)} (${quoted(prefixLabel(landing.prefix))} of ${landing.runUrl}).${landing.rehearsalSkipped === true ? " The ARM64 release rehearsal was skipped, not passed: the Node, engine or stock worker pins changed." : ""}`;

const PullMergeState = Schema.Struct({
  mergeCommit: Schema.String,
  state: Schema.String,
});
const decodePullMergeState = Schema.decodeUnknownSync(
  Schema.fromJsonString(PullMergeState)
);

const pullMergeState = (
  number: number,
  tries = 3
): typeof PullMergeState.Type => {
  try {
    return decodePullMergeState(
      runAfterRateLimit("gh", [
        "pr",
        "view",
        String(number),
        "--json",
        "state,mergeCommit",
        "--jq",
        '{state, mergeCommit: (.mergeCommit.oid // "")}',
      ])
    );
  } catch (error) {
    throwIfRateLimited();
    if (tries <= 1) {
      throw error;
    }
    return pullMergeState(number, tries - 1);
  }
};

/** Retries missing landing comments that an earlier rate-limited finish could not post. */
const retryLandingComments = (
  landings: readonly LandingNote[],
  term: RestRequestTerm
): void => {
  for (const landing of landings) {
    if (currentRateLimitPause() !== undefined) {
      return;
    }
    try {
      const pull = pullMergeState(landing.number);
      if (pull.state !== "MERGED") {
        console.log(
          `::notice title=Lander landing replay skipped::#${landing.number} is ${pull.state}; no landing comment was posted.`
        );
        continue;
      }
      if (pull.mergeCommit !== landing.sha) {
        console.log(
          `::notice title=Lander landing replay skipped::#${landing.number} merged as ${pull.mergeCommit}, not the recorded ${landing.sha}; no landing comment was posted.`
        );
        continue;
      }
      if (landingCommentExists(landing, term)) {
        continue;
      }
      const tree = api(
        [`repos/${repo()}/git/commits/${landing.sha}`, "--jq", ".tree.sha"],
        { firstPage: term }
      );
      if (tree === landing.tree) {
        if (!comment(landing.number, landingComment(landing), term)) {
          unsaidNote(LANDING_TITLE, landingNoteMessage(landing));
        }
        continue;
      }
      const where = `${quoted(prefixLabel(landing.prefix))} of ${landing.runUrl}`;
      const unmatched = `Landed as ${landing.sha}, but its tree could not be matched to the one CI passed (${where}): main moved while it merged; ${ciOnMain()}. The rest of this train stays queued.`;
      if (
        verdictRecord(comment(landing.number, unmatched, term)) === "annotation"
      ) {
        unsaidNote(UNMATCHED_TITLE, `#${landing.number}: ${unmatched}`);
      }
    } catch (error) {
      throwIfRateLimited();
      console.log(
        `Retrying the landing comment for #${landing.number} failed: ${firstLine(String(error))}`
      );
      unsaidNote(LANDING_TITLE, landingNoteMessage(landing));
    }
  }
};

const reportNotRetriedLandings = (
  landings: readonly LandingNote[],
  cutoff: string
): void => {
  for (const landing of landings) {
    const message = `Landing note for #${landing.number} at ${landing.sha} predates ${cutoff}; it was not retried.`;
    reportDiagnosticLine(
      `lander landing note pull_request=${landing.number} sha=${landing.sha} status=not retried cutoff=${cutoff}`
    );
    console.log(
      `::notice title=Lander landing note not retried::${commandText(message)}`
    );
  }
};

const skipWorkflowRun = (): boolean => {
  const source = workflowRunSource();
  // Fork workflow_run payloads carry no pull requests; the schedule or a dispatch picks their PRs up.
  if (source?.pull_requests?.length === 0) {
    console.log(
      "This workflow run has no associated pull requests; the queue is unchanged."
    );
    return true;
  }
  if (
    source?.id !== undefined &&
    source.run_attempt !== undefined &&
    duplicateWorkflowRun(source)
  ) {
    console.log(
      `Skipping duplicate workflow_run ${source.id} attempt ${source.run_attempt}; an earlier Land run handled it.`
    );
    return true;
  }
  return false;
};

/** Why a train is not of the default size, as its run says it. */
const SIZED_BY: Readonly<Record<Exclude<PreviousTrain, "default">, string>> = {
  small:
    "This train takes one pull request: the last train's prefixes could not all be read",
  split:
    "A batch was red: this train proves each prefix, to tell which pull request broke it",
  unread:
    "This train takes one pull request: whether the last train's could be read is not known",
};

const sayTrainSize = (previous: PreviousTrain): void => {
  if (previous !== "default") {
    console.log(SIZED_BY[previous]);
  }
};

/** Keeps those of the suspects the last train left that still are; undefined when it left none. */
const recallSuspects = (
  left: readonly Suspect[] | undefined,
  currentByNumber: ReadonlyMap<number, Reread>
): readonly Suspect[] | undefined => {
  if (left === undefined) {
    return undefined;
  }
  const queued = [...currentByNumber].map(([number, { candidate }]) => ({
    head: candidate.head,
    number,
  }));
  suspects = stillSuspects(left, queued, unreadPulls);
  return suspects;
};

/** A pick's train, and whether CI runs on each prefix of it. */
interface PickedTrain {
  readonly split: boolean;
  readonly train: readonly TrainPull[];
}

/** The train of the first source that gives one. */
const firstTrain = <T>(
  sources: readonly TrainSource<T>[],
  join: (each: T, ahead: readonly TrainPull[]) => TrainPull | undefined
): PickedTrain => {
  for (const { asks, from, says } of sources) {
    sayTrainSize(asks);
    if (says !== undefined) {
      console.log(says);
    }
    const size = nextTrainSize(process.env.LAND_TRAIN_SIZE, asks);
    const train = takeTrain(from, join, size);
    if (train.length > 0) {
      return { split: asks === "split", train };
    }
  }
  return { split: false, train: [] };
};

/** Main's workflows are no longer this run's: a new run, which has them, takes the queue. */
const leaveToNextRun = (): void => {
  console.log(
    "Main's workflows changed since this run started; the next run proves with them."
  );
  measurePhase("pick", "dispatch-next", again);
};

const pick = async (): Promise<void> => {
  if (measurePhase("pick", "preflight", skipWorkflowRun)) {
    return;
  }
  if (!measurePhase("pick", "workflow-check", workflowsCurrent)) {
    leaveToNextRun();
    return;
  }
  const runId = given("GITHUB_RUN_ID", /^\d+$/u);
  const retryCutoff = landingRetrySince();
  reportDiagnosticLine(
    `lander landing retry cutoff=${retryCutoff} older notes=not retried`
  );
  const pulls = measurePhase("pick", "list-pulls", listedPulls);
  if (pulls.length === 0) {
    const earlier = await measurePhaseAsync(
      "pick",
      "earlier-runs",
      async () =>
        await earlierRuns(runId, undefined, {
          includeTrainHistory: false,
          landingRetrySince: retryCutoff,
          readVerdicts: false,
        })
    );
    if (earlier === undefined) {
      return;
    }
    reportNotRetriedLandings(earlier.notRetriedLandings, retryCutoff);
    measurePhase("pick", "retry-landings", () => {
      retryLandingComments(earlier.landings, "L6");
    });
    if (currentRateLimitPause() !== undefined) {
      return;
    }
    measurePhase("pick", "cleanup-branches", clearQueueBranches);
    console.log("Nothing is listed.");
    return;
  }
  // Earlier verdicts cannot make an unapproved pull request enter the queue. Still read the
  // earlier annotations to retry any pending landing comment.
  noted = new Map();
  const queueProbe = measurePhase("pick", "queue-probe", () =>
    pickQueue(pulls)
  );
  const confirmedQueue = queueProbe.queued.filter(
    (candidate) => candidate.entry.kind === "approved"
  );
  if (confirmedQueue.length === 0) {
    const earlier = await measurePhaseAsync(
      "pick",
      "earlier-runs",
      async () =>
        await earlierRuns(runId, undefined, {
          includeTrainHistory: false,
          landingRetrySince: retryCutoff,
          readVerdicts: false,
        })
    );
    if (earlier === undefined) {
      return;
    }
    reportNotRetriedLandings(earlier.notRetriedLandings, retryCutoff);
    measurePhase("pick", "retry-landings", () => {
      retryLandingComments(earlier.landings, "L6");
    });
    if (currentRateLimitPause() !== undefined) {
      return;
    }
    measurePhase("pick", "cleanup-branches", clearQueueBranches);
    console.log(
      queueProbe.unreadable === 0
        ? "Nothing is queued."
        : "No queue entry is confirmed."
    );
    return;
  }
  const [oldestCandidate] = confirmedQueue;
  if (oldestCandidate === undefined) {
    throw new Error("a non-empty pick queue has an oldest candidate");
  }
  const confirmedNumbers = new Set(
    confirmedQueue.map((candidate) => candidate.number)
  );
  const confirmedPulls = pulls.filter((pull) =>
    confirmedNumbers.has(pull.number)
  );
  const earlier = await measurePhaseAsync(
    "pick",
    "earlier-runs",
    async () =>
      await earlierRuns(runId, undefined, {
        landingRetrySince: retryCutoff,
        verdictsSince: oldestCandidate.queuedAt,
      })
  );
  if (earlier === undefined) {
    return;
  }
  reportNotRetriedLandings(earlier.notRetriedLandings, retryCutoff);
  noted = earlier.verdicts;
  const { queued: initiallyQueued } = measurePhase(
    "pick",
    "queue-recheck",
    () => pickQueue(confirmedPulls)
  );
  if (initiallyQueued.length === 0) {
    measurePhase("pick", "retry-landings", () => {
      retryLandingComments(earlier.landings, "L");
    });
    if (currentRateLimitPause() !== undefined) {
      return;
    }
    measurePhase("pick", "cleanup-branches", clearQueueBranches);
    console.log("Nothing is queued.");
    return;
  }
  const { currentByNumber, queued } = recheckCandidates(initiallyQueued);
  // Finish every read of the queue before a verdict or a queue-branch push. A rate limit during this
  // pass leaves the queue for the next scheduled run instead of acting on a partial read. Only
  // whether GitHub can rebase one is asked while stacking; a limit there drops this train as well.
  verdictReads = currentByNumber;
  if (queued.length === 0) {
    measurePhase("pick", "retry-landings", () => {
      retryLandingComments(earlier.landings, "L");
    });
    if (currentRateLimitPause() !== undefined) {
      return;
    }
    measurePhase("pick", "cleanup-branches", clearQueueBranches);
    console.log("Nothing is queued.");
    return;
  }
  measurePhase("pick", "retry-landings", () => {
    retryLandingComments(earlier.landings, "L");
  });
  if (currentRateLimitPause() !== undefined) {
    return;
  }
  measurePhase("pick", "cleanup-branches", clearQueueBranches);
  const base = measurePhase("pick", "fetch-main", trainBase);
  if (base === undefined) {
    leaveToNextRun();
    return;
  }
  const stacks = new Map(
    pulls.flatMap((pull): [number, number][] =>
      pull.stack === undefined ? [] : [[pull.number, pull.stack]]
    )
  );
  const join = (
    { number }: { readonly number: number },
    ahead: readonly TrainPull[]
  ): TrainPull | undefined => {
    let joined: TrainPull | undefined;
    // One pull request that fails in a way nobody foresaw must not hold up the rest of the queue.
    // Each prefix is pushed as it joins, so one GitHub declines leaves the train alone.
    try {
      const current = currentByNumber.get(number);
      if (current !== undefined) {
        joined = measurePhase("pick", "stack-pull", () =>
          tryOne(number, current, { ahead, base, runId, stacks })
        );
      }
    } catch (error) {
      throwIfRateLimited();
      console.log(
        `#${number} is passed over this time: ${firstLine(String(error))}`
      );
    }
    return joined;
  };
  const { split, train } = firstTrain(
    trainSources(
      earlier.previous,
      queued,
      recallSuspects(earlier.suspects, currentByNumber)
    ),
    join
  );
  if (train.length === 0) {
    console.log("No queued pull request is ready yet.");
    return;
  }
  console.log(
    `Train onto main's ${short(base)}: ${train.map((each) => `#${each.number}`).join(", ")}; CI runs on ${split ? "each prefix" : "all of it once"} next`
  );
  output({
    prefixes: JSON.stringify(
      toProve(
        base,
        train.map((each) => each.rebased),
        split
      )
    ),
    train: JSON.stringify({
      base,
      pulls: train,
      split,
      suspects: suspectsAfter(suspects, [], settled),
    }),
  });
};

const FinishPull = Schema.Struct({
  baseRefName: Schema.String,
  headRefName: Schema.String,
  headRefOid: Schema.String,
  /** The repository its branch is in; empty once a fork is deleted. */
  headRepository: Schema.String,
  /** The number of the GitHub stack it is in. */
  stack: Schema.NullOr(Schema.Int),
  state: Schema.String,
});
const decodeFinishPull = Schema.decodeUnknownSync(
  Schema.fromJsonString(FinishPull)
);

/**
 * The commit a pull request merged as, or "" when it is not merged. Asked up to three times: once
 * a merge answered with an error, this is how a merge that went through is still told apart.
 */
const mergedAs = (number: number, tries = 3): string => {
  const pull = pullMergeState(number, tries);
  return pull.state === "MERGED" ? pull.mergeCommit : "";
};

/** Merges with GitHub's rebase, pinned to the proved head. */
const merge = (number: number, head: string): MergeAnswer => {
  ciTaken = false;
  try {
    const sha = api([
      "-X",
      "PUT",
      `repos/${repo()}/pulls/${number}/merge`,
      "-f",
      "merge_method=rebase",
      "-f",
      `sha=${head}`,
      "--jq",
      ".sha",
    ]);
    return SHA.test(sha) ? { kind: "merged", sha } : { kind: "uncertain" };
  } catch (error) {
    // GitHub can carry a merge out and still answer with an error: trust the pull request's state.
    let state: string;
    try {
      state = mergedAs(number);
    } catch {
      return { kind: "uncertain" };
    }
    return state === ""
      ? {
          kind: "refused",
          message: ghSaid(
            error instanceof Error ? error.message : String(error)
          ),
        }
      : { kind: "merged", sha: state };
  }
};

/** Starts CI on main (workflow_dispatch); GitHub's answer when it took it. */
const dispatchCi = (details: boolean, afterRateLimit = false): string => {
  const args = [
    "-X",
    "POST",
    `repos/${repo()}/actions/workflows/ci.yml/dispatches`,
    "-f",
    "ref=main",
    ...(details ? ["-F", "return_run_details=true"] : []),
  ];
  return afterRateLimit ? apiAfterRateLimit(args) : api(args);
};

/** What landed this run: what is on their branches is given `main` once the merges are done. */
const landedPulls: Landed[] = [];

/** Whether GitHub took a CI run on main since the last merge was tried. */
let ciTaken = false;
/** Why main may hold what CI never ran on; said at the end of the run, unless CI was started on it. */
const unproved: string[] = [];

/** Whether GitHub took a dispatch of CI on main, and the run's address when it gave one. */
interface CiStarted {
  readonly taken: boolean;
  readonly url: string;
  readonly rateLimited: boolean;
}

const RUN_URL = /"html_url":\s*"(?<url>https:[^"]+)"/u;

/**
 * Starts CI on main and says whether GitHub took the dispatch, asking for the run's address first
 * and without it when that is refused.
 */
const startCiOnMain = (afterRateLimit = false): CiStarted => {
  for (const details of [true, false]) {
    try {
      const url =
        RUN_URL.exec(dispatchCi(details, afterRateLimit))?.groups?.url ?? "";
      ciTaken = true;
      return { taken: true, url, rateLimited: false } satisfies CiStarted;
    } catch (error) {
      // Taken with the budget's last call: the answer is lost, the run is not.
      if (
        currentRateLimitPause()?.completedWrites.some((write) =>
          write.includes("ci.yml")
        ) === true
      ) {
        ciTaken = true;
      }
      if (afterRateLimit && error === currentRateLimitPause()) {
        return { taken: false, url: "", rateLimited: true } satisfies CiStarted;
      }
      if (!afterRateLimit) {
        throwIfRateLimited();
      }
      console.log(`Starting CI on main failed: ${firstLine(String(error))}`);
    }
  }
  return { taken: false, url: "", rateLimited: false } satisfies CiStarted;
};

/** Keeps why main may hold what CI never ran on, for the end of the run (sayUnproved). */
const mainUnproved = (why: string): void => {
  unproved.push(why);
};

const ciOnMain = (): string => {
  let started: CiStarted = { rateLimited: true, taken: false, url: "" };
  try {
    started = startCiOnMain();
  } catch {
    // The rate limit was reached on this call or before it.
  }
  if (!started.taken && !ciTaken) {
    return "starting CI on main's tip failed, so start it by hand: gh workflow run ci.yml --ref main";
  }
  return started.url === ""
    ? "GitHub took a CI run on main's tip"
    : `CI runs on main's tip: ${started.url}`;
};

const JobSchema = Schema.Struct({
  conclusion: Schema.NullOr(Schema.String),
  name: Schema.String,
  status: Schema.String,
});
const decodeJob = Schema.decodeUnknownSync(Schema.fromJsonString(JobSchema));

/** The newest attempt of every job of this run; empty when GitHub did not list them. */
const runJobs = (runId: string): readonly Job[] => {
  try {
    return lines(
      api([
        "--paginate",
        `repos/${repo()}/actions/runs/${runId}/jobs?filter=latest&per_page=100`,
        "--jq",
        ".jobs[] | {name, status, conclusion}",
      ])
    ).map((line) => decodeJob(line));
  } catch (error) {
    throwIfRateLimited();
    console.log(`Listing this run's jobs failed: ${firstLine(String(error))}`);
    return [];
  }
};

/** A pull request of the train as finish weighs it: where it stands in the train, and what proved it. */
interface InTrain {
  readonly pull: TrainPull;
  readonly prefix: number;
  readonly ahead: readonly number[];
  readonly runUrl: string;
  readonly rehearsalSkipped: boolean;
  /** The others of its batch, when CI ran on them together only. */
  readonly together: readonly number[];
}

const readFinishPull = (number: number): typeof FinishPull.Type =>
  decodeFinishPull(
    api([
      `repos/${repo()}/pulls/${number}`,
      "--jq",
      '{baseRefName: .base.ref, headRefName: .head.ref, headRefOid: .head.sha, headRepository: (.head.repo.full_name // ""), stack: .stack.number, state}',
    ])
  );

/** A pull request of the train as GitHub has it now; asked again when it does not answer. */
const finishPull = (number: number, tries = 3): typeof FinishPull.Type => {
  try {
    return readFinishPull(number);
  } catch (error) {
    throwIfRateLimited();
    if (tries <= 1) {
      throw error;
    }
    return finishPull(number, tries - 1);
  }
};

/**
 * afterProof on a pull request whose prefix passed, as it is now. `base` is the commit main must be
 * on for it.
 */
const verdictOn = (
  { ahead, prefix, pull, runUrl }: InTrain,
  now: typeof FinishPull.Type,
  base: string,
  mainNow: () => string
): ReturnType<typeof afterProof> => {
  // Still queued by an approval of the head that was proved, its writer's access asked again, not
  // taken from what pick learned.
  const entry = entryOf(pull.number, permissionOf);
  return afterProof({
    ahead,
    base,
    baseNow: now.baseRefName,
    head: pull.head,
    headNow: now.headRefOid,
    mainNow: mainNow(),
    open: now.state === "open",
    prefix,
    proved: "success",
    queued: entry.kind === "approved" && entry.head === pull.head,
    runUrl,
  });
};

const readLandingTree = (landing: LandingNote): string => {
  try {
    return api([
      `repos/${repo()}/git/commits/${landing.sha}`,
      "--jq",
      ".tree.sha",
    ]);
  } catch {
    if (currentRateLimitPause() !== undefined) {
      unsaidNote(LANDING_TITLE, landingNoteMessage(landing));
      currentRateLimitPause()?.addContext(
        `The merge of #${landing.number} is confirmed as ${landing.sha}; the next pick will verify the landed tree and retry its landing comment.`
      );
    }
    throwIfRateLimited();
    return "";
  }
};

const postLandingComment = (landing: LandingNote): void => {
  try {
    if (!comment(landing.number, landingComment(landing))) {
      unsaidNote(LANDING_TITLE, landingNoteMessage(landing));
    }
  } catch (error) {
    const pause = currentRateLimitPause();
    if (pause !== undefined) {
      if (
        !pause.completedWrites.includes(
          `posted a comment on #${landing.number}`
        )
      ) {
        unsaidNote(LANDING_TITLE, landingNoteMessage(landing));
      }
      throwIfRateLimited();
    }
    throw error;
  }
};

const confirmedLanding = (
  one: InTrain,
  now: typeof FinishPull.Type,
  expected: string,
  sha: string
): string | undefined => {
  output({ landed: "true" });
  landedPulls.push({
    branch: now.headRefName,
    head: one.pull.head,
    number: one.pull.number,
    repository: now.headRepository,
    sha,
  });
  const landing: LandingNote = {
    base: expected,
    number: one.pull.number,
    prefix: one.prefix,
    rehearsalSkipped: one.rehearsalSkipped,
    runUrl: one.runUrl,
    sha,
    together: one.together,
    tree: one.pull.tree,
  };
  const actualTree = readLandingTree(landing);
  console.log(`#${landing.number} landed as ${sha}`);
  if (actualTree === landing.tree) {
    postLandingComment(landing);
    return sha;
  }
  const where = `${quoted(prefixLabel(one.prefix))} of ${one.runUrl}`;
  mainUnproved(
    `#${landing.number} landed as ${sha}, and its tree could not be matched to the one CI passed`
  );
  const unmatched = `Landed as ${sha}, but its tree could not be matched to the one CI passed (${where}): main moved while it merged, or GitHub did not answer; ${ciOnMain()}. The rest of this train stays queued.`;
  const said =
    currentRateLimitPause() === undefined &&
    verdictRecord(comment(landing.number, unmatched)) === "comment";
  if (!said) {
    unsaidNote(UNMATCHED_TITLE, `#${landing.number}: ${unmatched}`);
  }
  return undefined;
};

/**
 * Whether a proved pull request is in no GitHub stack. pick dissolved the one it was in; another
 * pull request may have been opened on it since. Asked before main's tip is read, so nothing slow
 * stands between that read and the merge.
 */
const freeOfStack = (
  number: number,
  head: string,
  now: typeof FinishPull.Type,
  deadline: number
): boolean => {
  // One closed, pushed to or given another base since is not landed anyway: its stack is left alone.
  const mayLand =
    now.state === "open" &&
    now.headRefOid === head &&
    now.baseRefName === "main";
  if (now.stack === null || !mayLand) {
    return true;
  }
  if (!unstacked(number, head, now.stack)) {
    return false;
  }
  const inTime = mayMergeAnother(Date.now(), deadline);
  if (!inTime) {
    console.log(
      `The time left after dissolving its stack does not cover merging #${number}: it stays queued`
    );
  }
  return inTime;
};

/** GitHub answered neither the merge nor whether it happened: CI is started on main, and it is said. */
const uncertainMerge = (one: InTrain): void => {
  const { number } = one.pull;
  mainUnproved(`GitHub did not say whether #${number} merged`);
  const pauseOnEntry = currentRateLimitPause();
  let started: CiStarted;
  try {
    started = startCiOnMain(pauseOnEntry !== undefined);
  } catch (error) {
    const pause = currentRateLimitPause();
    if (pause === undefined) {
      throw error;
    }
    pause.addContext(
      `The merge and CI outcomes for #${number} are unresolved because GitHub rate-limited the CI dispatch. Check the pull request's merge state and start CI with \`gh workflow run ci.yml --ref main\`.`
    );
    return;
  }
  const pause = currentRateLimitPause();
  if (pause !== undefined) {
    let context: string;
    if (started.taken) {
      const runUrlSuffix = started.url === "" ? "" : `: ${started.url}`;
      context = `The merge outcome for #${number} is unresolved. CI was dispatched on main's tip${runUrlSuffix}. Check the pull request's merge state and the CI run.`;
    } else if (started.rateLimited) {
      context = `The merge and CI outcomes for #${number} are unresolved because GitHub rate-limited the CI dispatch. Check the pull request's merge state and start CI with \`gh workflow run ci.yml --ref main\`.`;
    } else {
      context = `The merge outcome for #${number} is unresolved, and CI could not be dispatched. Check the pull request's merge state and start CI with \`gh workflow run ci.yml --ref main\`.`;
    }
    pause.addContext(context);
    return;
  }
  process.exitCode = 1;
  console.log(
    `::error::GitHub did not answer whether #${number} merged; the train stops here`
  );
  let ci: string;
  if (started.taken) {
    ci =
      started.url === ""
        ? "GitHub took a CI run on main's tip"
        : `CI runs on main's tip: ${started.url}`;
  } else {
    ci =
      "starting CI on main's tip failed, so start it by hand: gh workflow run ci.yml --ref main";
  }
  comment(
    number,
    `GitHub did not answer whether this merged (${quoted(prefixLabel(one.prefix))} of ${one.runUrl}); ${ci}. If it is still open, it stays queued and the next run tries again.`
  );
};

/**
 * Lands one pull request whose prefix passed, if main is still `expected`; the commit main is on
 * once it has, or undefined when the train stops here.
 */
const landOne = (
  one: InTrain,
  expected: string,
  deadline: number
): string | undefined => {
  const { number, head } = one.pull;
  const now = finishPull(number);
  if (!freeOfStack(number, head, now, deadline)) {
    return undefined;
  }
  const after = verdictOn(one, now, expected, () =>
    api([`repos/${repo()}/git/ref/heads/main`, "--jq", ".object.sha"])
  );
  if (after.kind === "keep") {
    console.log(`#${number} stays as it is: ${after.reason}`);
    return undefined;
  }
  if (after.kind === "bounce") {
    verdict(number, head, after.reason);
    return undefined;
  }
  const answer = merge(number, head);
  if (answer.kind === "merged") {
    settled.add(number);
  }
  if (answer.kind === "uncertain") {
    uncertainMerge(one);
    return undefined;
  }
  if (currentRateLimitPause() !== undefined) {
    if (answer.kind === "merged") {
      const pause = currentRateLimitPause();
      const started = startCiOnMain(true);
      if (started.taken) {
        output({ landed: "true" });
        return answer.sha;
      }
      if (landedPulls.length === 0) {
        output({ landed: "false" });
      }
      mainUnproved(`#${number} merged as ${answer.sha}`);
      const landing: LandingNote = {
        base: expected,
        number,
        prefix: one.prefix,
        rehearsalSkipped: one.rehearsalSkipped,
        runUrl: one.runUrl,
        sha: answer.sha,
        together: one.together,
        tree: one.pull.tree,
      };
      unsaidNote(LANDING_TITLE, landingNoteMessage(landing));
      pause?.addContext(
        `#${number} merged as ${answer.sha}, but CI on main was not dispatched${started.rateLimited ? " because GitHub rate-limited the dispatch" : ""}. Check the pull request's merge state and run \`gh workflow run ci.yml --ref main\`.`
      );
    }
    return undefined;
  }
  if (answer.kind === "refused") {
    if (refusalPasses(answer.message)) {
      console.log(
        `#${number} stays queued: GitHub refused the merge for now (${mergeRefusal(answer.message)}); it is proved again`
      );
    } else {
      verdict(number, head, mergeRefusal(answer.message));
    }
    return undefined;
  }
  return confirmedLanding(one, now, expected, answer.sha);
};

/** The train pick handed over, every commit in it checked to be one. */
const givenTrain = (): typeof Train.Type => {
  const train = decodeTrain(given("LAND_TRAIN", /^\{.*\}$/u));
  const commits = [
    train.base,
    ...train.pulls.flatMap((each) => [each.head, each.rebased, each.tree]),
  ];
  if (!commits.every((sha) => SHA.test(sha))) {
    throw new Error("LAND_TRAIN is not set as expected");
  }
  return train;
};

/**
 * What becomes of the pull request right after those that merged: its verdict when it broke its
 * prefix (breaker), and otherwise it stays, said on the run.
 */
const settleNext = (
  train: TrainVerdict,
  landed: number,
  base: string,
  inTrain: (index: number) => InTrain | undefined
): void => {
  const { next } = train;
  if (next === undefined) {
    return;
  }
  const one = inTrain(next.index);
  if (next.outcome === "unknown") {
    console.log(
      `${pullRef(one?.pull.number)} and those after it stay queued: CI gave no complete answer on ${prefixLabel(next.index + 1)}`
    );
    return;
  }
  if (breaker(train, landed) === undefined || one === undefined) {
    console.log(
      `${pullRef(one?.pull.number)} stays queued: its prefix did not pass, but not every pull request ahead of it landed, so the next train proves it again`
    );
    return;
  }
  // Proved on main's tip the train started from with those ahead of it. Its verdict goes through
  // verdict() alone, which reads it again: one that cannot be read gets it as an annotation.
  verdict(
    one.pull.number,
    one.pull.head,
    failedProof({
      ahead: one.ahead,
      base,
      prefix: one.prefix,
      proved: next.outcome === "cancelled" ? "cancelled" : "failure",
      runUrl: one.runUrl,
    })
  );
};

/**
 * Whether every pull request of a batch may still land, asked before the first does: CI passed on
 * all of them together, so one that was pushed to, taken out or closed keeps the others back too,
 * and the next train proves what is queued then.
 */
const allStillLand = (
  train: typeof Train.Type,
  inTrain: (index: number) => InTrain | undefined
): boolean =>
  train.pulls.every(({ number }, index) => {
    const one = inTrain(index);
    const after =
      one === undefined
        ? undefined
        : verdictOn(one, finishPull(number), train.base, () => train.base);
    if (after?.kind === "merge") {
      return true;
    }
    console.log(
      `None of the batch lands: #${number} no longer may (${after?.reason ?? "it is not in the train"})`
    );
    return false;
  });

const landPull = (
  one: InTrain,
  expectedBase: string,
  deadline: number
): string | undefined =>
  measurePhase("finish", "land-pull", () =>
    landOne(one, expectedBase, deadline)
  );

const retargetAll = (deadline: number): void => {
  measurePhase("finish", "retarget-above", () => {
    for (const each of landedPulls) {
      retargetAbove(each, deadline);
    }
  });
};

/** What CI said about a train, and what becomes of it. */
interface TrainReading {
  readonly inTrain: (index: number) => InTrain | undefined;
  /** CI gave no complete answer on some of it. */
  readonly small: boolean;
  readonly verdict: TrainVerdict;
  /** CI ran once on several pull requests together: they land all or, when it was red, none. */
  readonly whole: boolean;
}

const readTrain = (
  train: typeof Train.Type,
  jobs: readonly Job[],
  proved: string,
  runUrl: string
): TrainReading => {
  const count = train.pulls.length;
  const whole = train.split === false && count > 1;
  const { outcomes, unknown } = whole
    ? batchOutcome(jobs, count, proved)
    : prefixOutcomes(jobs, count, proved);
  const numbers = train.pulls.map((each) => each.number);
  const small = wantsSmallTrain(outcomes);
  const verdictOfTrain = whole
    ? batchVerdict(outcomes[0], count)
    : trainVerdict(outcomes);
  if (small) {
    // Nothing lands or gets a verdict on a prefix CI gave no complete answer on. The next run that
    // has a train reads this annotation, whatever starts it, and takes a train of one.
    runErrors.push({
      message: `CI gave no complete answer on ${unknown.join("; ")}; nothing lands from there on, and the next train takes one pull request`,
      title: SMALL_TRAIN,
    });
  } else if (whole && verdictOfTrain.merge === 0) {
    // Red together says nothing about any one of them: no verdict, and the next runs split it.
    suspects = suspectsAfter(suspects, train.pulls, settled);
    splitWhy = `CI was red on ${numbers.map((number) => `#${number}`).join(", ")} together (${runUrl}); none lands or gets a verdict, and the next trains prove each prefix of at most ${SPLIT_SIZE} of the suspects, and nothing else while one of them can be proved`;
  }
  console.log(
    whole
      ? `The batch of ${count}: ${outcomes.join("")}`
      : `Prefixes: ${outcomes.map((outcome, index) => `${prefixLabel(index + 1)} ${outcome}`).join(", ")}`
  );
  return {
    inTrain: (index) => {
      const pull = train.pulls[index];
      const prefix = whole ? count : index + 1;
      return pull === undefined
        ? undefined
        : {
            ahead: whole ? [] : numbers.slice(0, index),
            prefix,
            pull,
            rehearsalSkipped: rehearsalSkipped(jobs, prefix),
            runUrl,
            together: whole
              ? numbers.filter((number) => number !== pull.number)
              : [],
          };
    },
    small,
    verdict: verdictOfTrain,
    whole,
  };
};

/** Merges what passed, in order, until one does not land or the time runs short; how many landed. */
const mergeTrain = (
  train: typeof Train.Type,
  { inTrain, verdict: { merge: merges } }: TrainReading,
  deadline: number
): number => {
  let expected = train.base;
  let landed = 0;
  while (landed < merges) {
    if (currentRateLimitPause() !== undefined) {
      break;
    }
    if (!mayMergeAnother(Date.now(), deadline)) {
      console.log(
        `The time left does not cover another merge: ${pullRef(inTrain(landed)?.pull.number)} and those after it are not landed this run, and stay queued`
      );
      break;
    }
    const one = inTrain(landed);
    let next: string | undefined;
    // An error here must not lose what landed before it: the train stops and the rest stays queued.
    try {
      next = one === undefined ? undefined : landPull(one, expected, deadline);
    } catch (error) {
      throwIfRateLimited();
      console.log(
        `::error::Landing ${pullRef(one?.pull.number)} failed, so the train stops here: ${firstLine(String(error))}`
      );
    }
    if (next === undefined) {
      break;
    }
    expected = next;
    landed += 1;
  }
  return landed;
};

/**
 * A batch that stopped halfway leaves main at a state CI never ran on, and a push made with this
 * token starts none: CI is started on it, whatever stopped the batch, a rate limit included. When
 * GitHub does not take that either, the run fails and says so.
 */
const settleHalfBatch = (merges: number): void => {
  const landed = landedPulls.length;
  if (landed === 0 || landed >= merges) {
    return;
  }
  console.log(
    `::warning::Only ${landed} of the ${merges} proved together landed`
  );
  mainUnproved(
    `Only ${landed} of the ${merges} proved together landed (${landedPulls.map((each) => `#${each.number}`).join(", ")})`
  );
  if (ciTaken) {
    return;
  }
  try {
    startCiOnMain(currentRateLimitPause() !== undefined);
  } catch {
    // The limit was reached on this very call.
  }
};

/** Merges a batch CI passed on together: all of it, or as far as GitHub lets it. */
const mergeBatch = (
  train: typeof Train.Type,
  reading: TrainReading,
  deadline: number
): number => {
  const { merge: merges } = reading.verdict;
  if (merges === 0 || !allStillLand(train, reading.inTrain)) {
    return 0;
  }
  try {
    return mergeTrain(train, reading, deadline);
  } finally {
    settleHalfBatch(merges);
  }
};

/** Lands what the train proved; whether the lander should start again. */
const finish = (): boolean => {
  const deadline = finishDeadline(
    Number(given("LAND_FINISH_STARTED", /^\d+$/u)) * 1000
  );
  const train = givenTrain();
  suspects = train.suspects ?? [];
  splitWhy =
    "Suspects of a red batch neither landed nor got a verdict yet: the next train takes only those still queued";
  const runId = given("GITHUB_RUN_ID", /^\d+$/u);
  const runUrl = given("LAND_RUN_URL", /^https:\/\/github\.com\/[\w./-]+$/u);
  const proved = given("LAND_PROVED", /^[a-z_]+$/u);
  measurePhase("finish", "cleanup-branches", () => {
    // The last ones, which CI ran on; the next pick clears any other.
    const { length } = train.pulls;
    for (
      let prefix = length;
      prefix > 0 && prefix > length - SPLIT_SIZE;
      prefix -= 1
    ) {
      attemptApi([
        "-X",
        "DELETE",
        `repos/${repo()}/git/refs/heads/${trainBranch(runId, prefix)}`,
      ]);
    }
  });
  const jobs = measurePhase("finish", "read-prefixes", () => runJobs(runId));
  const reading = readTrain(train, jobs, proved, runUrl);
  const landed = (reading.whole ? mergeBatch : mergeTrain)(
    train,
    reading,
    deadline
  );
  if (currentRateLimitPause() !== undefined) {
    return false;
  }
  measurePhase("finish", "settle", () => {
    settleNext(reading.verdict, landed, train.base, reading.inTrain);
  });
  retargetAll(deadline);
  if ((reading.small && landed === 0) || unsaid) {
    // Said on the run as a failure, so it shows.
    process.exitCode = 1;
  }
  // A train of one that CI gave no answer on would only be proved again the same way: the
  // schedule tries again later instead of a run started at once.
  return !(reading.small && train.pulls.length === 1);
};

const reportRateLimitPause = (
  step: string,
  pause: RateLimitPauseError
): void => {
  const resetAt = rateLimitResetAt(pause);
  const reset =
    resetAt === undefined
      ? "GitHub did not return a reset time; the next scheduled run will try again."
      : `The GitHub API budget resets at ${new Date(resetAt * 1000).toISOString()}.`;
  const writes =
    pause.completedWrites.length === 0
      ? ""
      : ` Completed before pausing: ${pause.completedWrites.join("; ")}.`;
  const context =
    pause.context.length === 0 ? "" : ` ${pause.context.join(" ")}`;
  const message = `The lander ${step} step paused after GitHub rate-limited an API request. ${reset}${writes}${context} No further changes will be attempted in this run.`;
  console.log(`::notice title=GitHub API rate limit::${commandText(message)}`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary !== undefined) {
    appendFileSync(summary, `## GitHub API rate limit pause\n\n${message}\n`);
  }
};

/** Says once, when CI could not be started on it, that main may hold what CI never ran on. */
const sayUnproved = (): void => {
  if (unproved.length === 0 || ciTaken) {
    return;
  }
  unsaidNote(
    UNPROVED_MAIN_TITLE,
    `${unproved.join("; ")}. CI could not be started on main as it is now: gh workflow run ci.yml --ref main`
  );
  unproved.length = 0;
};

const flushRunAnnotations = (): void => {
  sayUnproved();
  const left = suspectsAfter(suspects, [], settled);
  if (splitWhy !== undefined && left.length > 0) {
    // Last of all, so it names those left whatever stopped this script, a rate limit included. A job
    // that failed before it started leaves none: the next train is then an ordinary batch.
    runErrors.push({
      message: splitNote(splitWhy, left),
      title: SPLIT_TRAIN,
    });
  }
  if (unsaid) {
    output({ unsaid: "true" });
  }
  for (const note of [...runErrors, ...unsaidNotes]) {
    console.log(`::error title=${note.title}::${commandText(note.message)}`);
  }
};

export const runLandStep = async (
  step: "pick" | "finish",
  action: () => void | Promise<void>,
  report: (
    step: string,
    pause: RateLimitPauseError
  ) => void = reportRateLimitPause
): Promise<void> => {
  try {
    try {
      await action();
    } catch (error) {
      if (currentRateLimitPause() === undefined) {
        flushRunAnnotations();
        throw error;
      }
    }
    const pause = currentRateLimitPause();
    if (pause !== undefined) {
      process.exitCode = 0;
      output({ paused: "true" });
      report(step, pause);
      flushRunAnnotations();
      return;
    }
    flushRunAnnotations();
  } finally {
    reportRequestCounts(step);
  }
};

if (import.meta.main) {
  const [step] = process.argv.slice(2);
  if (step === "pick") {
    await runLandStep("pick", pick);
  } else if (step === "finish") {
    await runLandStep("finish", () => {
      let restart = true;
      try {
        restart = finish();
      } finally {
        // Whatever happened to this train, the rest of the queue goes on.
        if (restart && currentRateLimitPause() === undefined) {
          measurePhase("finish", "dispatch-next", again);
        }
      }
    });
  } else {
    console.error("Usage: node scripts/lander.ts pick|finish");
    process.exitCode = 2;
  }
}
