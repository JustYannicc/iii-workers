// The lander: lands queued pull requests in trains, in GitHub Actions (.github/workflows/land.yml),
// so main only ever moves to a tree CI passed on. The `land` label lists a pull request in the queue;
// what queues it is a comment `Queued to land at <head>.` from someone who can write to the
// repository, naming its exact head. A push after that takes it out of the queue.
//   node scripts/lander.ts pick     up to TRAIN_SIZE of the oldest ready pull requests, stacked onto
//                                   main's tip in queue order, each rebased onto the one before; each
//                                   prefix's top commit is pushed to land-queue/train-<run>-<n> for CI
//                                   to prove, all in parallel, and the train goes to $GITHUB_OUTPUT
//   node scripts/lander.ts finish   after CI on every prefix: reads each prefix's jobs from this run,
//                                   merges the pull requests of the longest prefix that passed with
//                                   every shorter one, in order, each with GitHub's rebase pinned to
//                                   its proved head and only while main is the commit the one before
//                                   left it on; bounces the one whose prefix failed after them, and
//                                   says on each pull request why not when it does not merge
// No state is carried from one run to the next. Both run from main's checkout with a token that can
// write. No code of a pull request runs here: the rebase happens in a throwaway worktree with hooks
// off, and CI runs it read-only. The decisions are pure, in lander-decision.ts; this file is the IO,
// kept in one module since pick and finish share every call to git and GitHub and the queue's reads.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";

import { decodePullRequest, short } from "./land-decision.ts";
import type { Candidate, Job, TrainVerdict } from "./lander-decision.ts";
import {
  afterProof,
  breaker,
  canWrite,
  LABEL,
  prefixLabel,
  prefixOutcomes,
  QUEUE_BRANCHES,
  queuedHead,
  queueOrder,
  quoted,
  readiness,
  refusalPasses,
  takeTrain,
  trainBranch,
  TRAIN_WHEN_UNREADABLE,
  trainSize,
  trainVerdict,
} from "./lander-decision.ts";

// No one call may hold the queue: a stalled fetch, push or API call is ended after this long.
const CALL_TIMEOUT_MS = 5 * 60 * 1000;

const run = (command: string, args: readonly string[], cwd?: string): string =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: CALL_TIMEOUT_MS,
  }).trim();

/** What gh said about a failed call: its own `gh:` line, not the command it ran. */
const ghSaid = (message: string): string => {
  const lines = message.split("\n").filter((line) => line.trim() !== "");
  return lines.findLast((line) => line.startsWith("gh:")) ?? lines.at(-1) ?? "";
};

// Every git call runs with hooks and filters off: a hook in the pull request's tree (core.hooksPath
// is a path inside the working tree) would otherwise run its code with this job's token, and a
// git-lfs filter would act on the pull request's .gitattributes.
const NO_HOOKS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "filter.lfs.process=",
  "-c",
  "filter.lfs.smudge=",
  "-c",
  "filter.lfs.required=false",
] as const;

const git = (args: readonly string[], cwd?: string): string =>
  run("git", [...NO_HOOKS, ...args], cwd);

const attempt = (command: string, args: readonly string[]): boolean => {
  try {
    run(command, args);
    return true;
  } catch {
    return false;
  }
};

const repo = (): string => {
  const name = process.env.GITHUB_REPOSITORY;
  if (name === undefined || !/^[\w.-]+\/[\w.-]+$/u.test(name)) {
    throw new Error("GITHUB_REPOSITORY is not set to owner/name");
  }
  return name;
};

const api = (args: readonly string[]): string => run("gh", ["api", ...args]);

const output = (values: Readonly<Record<string, string>>): void => {
  const file = process.env.GITHUB_OUTPUT;
  const lines = Object.entries(values).map(
    ([key, value]) => `${key}=${value}\n`
  );
  if (file === undefined) {
    process.stdout.write(lines.join(""));
    return;
  }
  appendFileSync(file, lines.join(""));
};

const comment = (number: number, body: string): void => {
  attempt("gh", [
    "api",
    `repos/${repo()}/issues/${number}/comments`,
    "-f",
    `body=${body}`,
  ]);
};

const unqueue = (number: number): boolean =>
  attempt("gh", [
    "api",
    "-X",
    "DELETE",
    `repos/${repo()}/issues/${number}/labels/${LABEL}`,
  ]);

const bounce = (number: number, reason: string): void => {
  console.log(`#${number} leaves the queue: ${reason}`);
  // Said once: when the label would not come off, the next run tries again and says it then.
  if (unqueue(number)) {
    comment(number, `Not landed: ${reason}.`);
  }
};

const Numbers = Schema.fromJsonString(Schema.Int);
const decodeNumber = Schema.decodeUnknownSync(Numbers);

/** The open pull requests with the label, every page of them. */
const queuedNumbers = (): number[] =>
  api([
    "--paginate",
    `repos/${repo()}/issues?labels=${LABEL}&state=open&per_page=100`,
    "--jq",
    ".[] | select(.pull_request != null) | .number",
  ])
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => decodeNumber(line));

const QueueCommentSchema = Schema.Struct({
  at: Schema.String,
  body: Schema.String,
  by: Schema.String,
});
const decodeQueueComment = Schema.decodeUnknownSync(
  Schema.fromJsonString(QueueCommentSchema)
);

/** What GitHub says someone may do in the repository; undefined when it did not answer. */
const permissionOf = (login: string): string | undefined => {
  if (!/^[\w-]+(?:\[bot\])?$/u.test(login)) {
    return "none";
  }
  try {
    return api([
      `repos/${repo()}/collaborators/${login}/permission`,
      "--jq",
      ".permission",
    ]);
  } catch (error) {
    // Someone GitHub does not know as a collaborator; anything else (a rate limit, a 5xx) is no
    // answer, and the pull request waits for one.
    return error instanceof Error && /HTTP 404/u.test(error.message)
      ? "none"
      : undefined;
  }
};

/** The newest queue comment on a pull request from someone who can write, and when it was written. */
interface QueueEntry {
  readonly queued: Candidate["queued"];
  readonly at: string;
}

/** When the label was last taken off: a queue comment from before that no longer counts. */
const LabelEventSchema = Schema.Struct({
  at: Schema.String,
  event: Schema.String,
});
const decodeLabelEvent = Schema.decodeUnknownSync(
  Schema.fromJsonString(LabelEventSchema)
);

/** When the label was last added and last taken off ("" for never). */
interface LabelTimes {
  readonly labeled: string;
  readonly unlabeled: string;
}

const labelTimes = (number: number): LabelTimes => {
  const events = api([
    "--paginate",
    `repos/${repo()}/issues/${number}/events?per_page=100`,
    "--jq",
    `.[] | select((.event == "labeled" or .event == "unlabeled") and .label.name == "${LABEL}") | {at: .created_at, event: .event}`,
  ])
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => decodeLabelEvent(line));
  const latest = (event: string): string =>
    events
      .filter((each) => each.event === event)
      .map((each) => each.at)
      .toSorted()
      .at(-1) ?? "";
  return { labeled: latest("labeled"), unlabeled: latest("unlabeled") };
};

/** How long a label may wait for its queue comment before it leaves the queue. */
const COMMENT_GRACE_MS = 10 * 60 * 1000;

// One lookup per login per run: anyone can post comments, and each lookup spends the token's
// hourly allowance.
const permissions = new Map<string, string | undefined>();
const cachedPermission = (login: string): string | undefined => {
  if (!permissions.has(login)) {
    permissions.set(login, permissionOf(login));
  }
  return permissions.get(login);
};

// Only these can hold write access; anyone else's comment is passed over without a lookup.
const MAY_WRITE = '["OWNER", "MEMBER", "COLLABORATOR"]';

const queueOf = (number: number): QueueEntry => {
  const { labeled, unlabeled } = labelTimes(number);
  const comments = api([
    "--paginate",
    `repos/${repo()}/issues/${number}/comments?per_page=100`,
    "--jq",
    `.[] | select((.body | startswith("Queued to land at ")) and (.author_association as $a | ${MAY_WRITE} | index($a))) | {at: .created_at, body: .body, by: (.user.login // "")}`,
  ])
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => decodeQueueComment(line))
    .toReversed();
  for (const each of comments) {
    const head = queuedHead(each.body);
    const permission = head === undefined ? "none" : cachedPermission(each.by);
    if (permission === undefined) {
      return { at: each.at, queued: { kind: "unknown" } };
    }
    if (head !== undefined && canWrite(permission)) {
      // Taken out of the queue after this comment (bounced, cancelled): a new one queues it again.
      return each.at <= unlabeled
        ? { at: each.at, queued: { kind: "stale" } }
        : { at: each.at, queued: { by: each.by, head, kind: "by-writer" } };
    }
  }
  const recent =
    labeled !== "" && Date.now() - Date.parse(labeled) < COMMENT_GRACE_MS;
  return { at: "", queued: { kind: "none", recent } };
};

type Rebased =
  | { readonly kind: "rebased"; readonly commit: string; readonly tree: string }
  | { readonly kind: "conflict"; readonly files: readonly string[] }
  | { readonly kind: "empty" }
  | { readonly kind: "moved" }
  | { readonly kind: "workflows"; readonly files: readonly string[] };

/** The head rebased onto `onto` (main's tip, or the train so far) in a throwaway worktree, hooks off. */
const rebase = (number: number, head: string, onto: string): Rebased => {
  git([
    "fetch",
    "--quiet",
    "origin",
    `+refs/pull/${number}/head:refs/land/head`,
  ]);
  if (git(["rev-parse", "refs/land/head"]) !== head) {
    return { kind: "moved" };
  }
  const folder = mkdtempSync(path.join(tmpdir(), "lander-"));
  const there = (args: readonly string[]): string =>
    git(
      [
        "-c",
        "user.name=github-actions[bot]",
        "-c",
        "user.email=41898282+github-actions[bot]@users.noreply.github.com",
        ...args,
      ],
      folder
    );
  try {
    git(["worktree", "add", "--quiet", "--detach", folder, head]);
    try {
      there(["rebase", "--quiet", onto]);
    } catch {
      const files = there(["diff", "--name-only", "--diff-filter=U"])
        .split("\n")
        .filter((file) => file !== "");
      there(["rebase", "--abort"]);
      return { files, kind: "conflict" };
    }
    // GitHub refuses a push or a merge that changes a workflow made with the token this job has,
    // and a token that may is one whose pushes start workflows, the pull request's among them.
    // Every commit of this pull request, not only the net change: GitHub refuses a push in which
    // any commit touches one.
    const workflows = [
      ...new Set(
        there([
          "log",
          "--format=",
          "--name-only",
          `${onto}..HEAD`,
          "--",
          ".github/workflows",
        ])
          .split("\n")
          .filter((file) => file !== "")
      ),
    ];
    if (workflows.length > 0) {
      return { files: workflows, kind: "workflows" };
    }
    const commit = there(["rev-parse", "HEAD"]);
    const tree = there(["rev-parse", "HEAD^{tree}"]);
    return tree === there(["rev-parse", `${onto}^{tree}`])
      ? { kind: "empty" }
      : { commit, kind: "rebased", tree };
  } finally {
    attempt("git", [...NO_HOOKS, "worktree", "remove", "--force", folder]);
    rmSync(folder, { force: true, recursive: true });
  }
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
});
const decodeTrain = Schema.decodeUnknownSync(Schema.fromJsonString(Train));

const behind = (ahead: readonly TrainPull[]): string =>
  ahead.length === 0
    ? ""
    : ` with ${ahead.map((each) => `#${each.number}`).join(", ")} ahead of it in this train`;

/** Stacks one ready pull request onto the train so far; what joined, or undefined. */
const stack = (
  number: number,
  head: string,
  base: string,
  ahead: readonly TrainPull[]
): TrainPull | undefined => {
  const onto = ahead.at(-1)?.rebased ?? base;
  const rebased = rebase(number, head, onto);
  if (rebased.kind === "moved") {
    console.log(`#${number} waits: its head moved since it was read`);
    return undefined;
  }
  if (rebased.kind === "conflict") {
    bounce(
      number,
      `it does not rebase cleanly onto main's ${short(base)}${behind(ahead)} (${rebased.files.map(quoted).join(", ")}): rebase on main${ahead.length === 0 ? "" : " once those land"}, resolve, push, and queue it again`
    );
    return undefined;
  }
  if (rebased.kind === "workflows") {
    bounce(
      number,
      `it changes GitHub workflows (${rebased.files.map(quoted).join(", ")}), which the lander's token can neither push nor merge: the maintainer merges it`
    );
    return undefined;
  }
  if (rebased.kind === "empty") {
    if (ahead.length === 0) {
      bounce(number, `every change of it is already on main's ${short(base)}`);
    } else {
      // Its changes are in the pull requests ahead of it: whether they land decides what it adds.
      console.log(
        `#${number} waits: it adds nothing to main's ${short(base)}${behind(ahead)}`
      );
    }
    return undefined;
  }
  console.log(
    `#${number}: ${short(head)} rebased onto main's ${short(base)}${behind(ahead)} as ${short(rebased.commit)}`
  );
  return { head, number, rebased: rebased.commit, tree: rebased.tree };
};

/** Reads one queued pull request and stacks it onto the train if it is ready; what joined. */
const tryOne = (
  number: number,
  queued: Candidate["queued"],
  base: string,
  ahead: readonly TrainPull[]
): TrainPull | undefined => {
  const pull = decodePullRequest(
    run("gh", [
      "pr",
      "view",
      String(number),
      "--json",
      "baseRefName,headRefOid,isDraft,state,statusCheckRollup",
    ])
  );
  if (pull.baseRefName !== "main") {
    bounce(
      number,
      `it merges into ${quoted(pull.baseRefName ?? "")}, and the lander lands into \`main\` only`
    );
    return undefined;
  }
  const ready = readiness({
    checks: pull.statusCheckRollup,
    head: pull.headRefOid,
    isDraft: pull.isDraft,
    queued,
  });
  if (ready.kind === "bounce") {
    bounce(number, ready.reason);
    return undefined;
  }
  if (ready.kind === "wait") {
    console.log(`#${number} waits: ${ready.reason}`);
    return undefined;
  }
  return stack(number, pull.headRefOid, base, ahead);
};

const entryOf = (number: number): QueueEntry => {
  try {
    return queueOf(number);
  } catch {
    return { at: "", queued: { kind: "unknown" } };
  }
};

/**
 * Starts the lander again while pull requests are queued; one waiting run is all GitHub keeps.
 * `train` asks the next run for a train of that size (land.yml's `train` input), else its default.
 */
const again = (train?: number): void => {
  try {
    if (queuedNumbers().length > 0) {
      attempt("gh", [
        "workflow",
        "run",
        "land.yml",
        "--ref",
        "main",
        ...(train === undefined ? [] : ["-f", `train=${train}`]),
      ]);
    }
  } catch (error) {
    // The schedule and the next CI run start the lander anyway.
    console.log(
      `Starting the lander again failed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`
    );
  }
};

/**
 * Whether main's workflows are the ones this run started from. The proof runs this run's own
 * ci.yml, while pick reads main as it is now: when a change to .github/ landed in between, the
 * next run, which starts from the new main, proves instead.
 */
const workflowsCurrent = (): boolean => {
  const started = process.env.GITHUB_SHA ?? "";
  if (!/^[0-9a-f]{40}$/u.test(started)) {
    return true;
  }
  git([
    "fetch",
    "--quiet",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
  ]);
  return (
    git(["diff", "--name-only", started, "origin/main", "--", ".github"]) === ""
  );
};

const SHA = /^[0-9a-f]{40}$/u;

const given = (name: string, pattern: RegExp): string => {
  const value = process.env[name] ?? "";
  if (!pattern.test(value)) {
    throw new Error(`${name} is not set as expected`);
  }
  return value;
};

/**
 * The branches earlier runs left under land-queue/: a run's finish deletes its own, but a cancelled
 * run never reaches it. Only one Land run goes at a time, so none of them is in use.
 */
const clearQueueBranches = (): void => {
  try {
    const left = git([
      "ls-remote",
      "--heads",
      "origin",
      `refs/heads/${QUEUE_BRANCHES}*`,
    ])
      .split("\n")
      .map((line) => line.split("\t")[1] ?? "")
      .filter((ref) => ref.startsWith(`refs/heads/${QUEUE_BRANCHES}`));
    if (left.length > 0) {
      git(["push", "--quiet", "origin", "--delete", ...left]);
    }
  } catch (error) {
    console.log(
      `Clearing old queue branches failed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`
    );
  }
};

const pick = (): void => {
  if (!workflowsCurrent()) {
    console.log(
      "Main's workflows changed since this run started; the next run proves with them."
    );
    again();
    return;
  }
  const runId = given("GITHUB_RUN_ID", /^\d+$/u);
  clearQueueBranches();
  const queued = queueOrder(
    queuedNumbers().map((number) => {
      const { at, queued: by } = entryOf(number);
      return { by, number, queuedAt: at };
    })
  );
  if (queued.length === 0) {
    console.log("Nothing is queued.");
    return;
  }
  // Main as it is after the queue was read, so the train starts from its newest tip.
  git([
    "fetch",
    "--quiet",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
  ]);
  const base = git(["rev-parse", "origin/main"]);
  const size = trainSize(process.env.LAND_TRAIN_SIZE);
  const train = takeTrain(
    queued,
    ({ by, number }, ahead: readonly TrainPull[]) => {
      let joined: TrainPull | undefined;
      // One pull request that fails in a way nobody foresaw must not hold up the rest of the queue.
      try {
        joined = tryOne(number, by, base, ahead);
      } catch (error) {
        console.log(
          `#${number} is passed over this time: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`
        );
      }
      return joined;
    },
    size
  );
  if (train.length === 0) {
    console.log("No queued pull request is ready yet.");
    return;
  }
  // Every prefix at once, or none: CI checks each out by the branch's commit.
  git([
    "push",
    "--quiet",
    "--atomic",
    "--force",
    "origin",
    ...train.map(
      (each, index) =>
        `${each.rebased}:refs/heads/${trainBranch(runId, index + 1)}`
    ),
  ]);
  console.log(
    `Train onto main's ${short(base)}: ${train.map((each) => `#${each.number}`).join(", ")}; CI runs on each prefix next`
  );
  output({
    prefixes: JSON.stringify(
      train.map((each, index) => ({ prefix: index + 1, ref: each.rebased }))
    ),
    train: JSON.stringify({ base, pulls: train }),
  });
};

const FinishPull = Schema.Struct({
  baseRefName: Schema.String,
  headRefOid: Schema.String,
  labels: Schema.Array(Schema.Struct({ name: Schema.String })),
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
  try {
    return run("gh", [
      "pr",
      "view",
      String(number),
      "--json",
      "state,mergeCommit",
      "--jq",
      'if .state == "MERGED" then .mergeCommit.oid else "" end',
    ]);
  } catch (error) {
    if (tries <= 1) {
      throw error;
    }
    return mergedAs(number, tries - 1);
  }
};

/** Merges with GitHub's rebase, pinned to the proved head; the new tip of main, or the refusal. */
const merge = (
  number: number,
  head: string
): { readonly sha: string } | { readonly refused: string } => {
  try {
    return {
      sha: api([
        "-X",
        "PUT",
        `repos/${repo()}/pulls/${number}/merge`,
        "-f",
        "merge_method=rebase",
        "-f",
        `sha=${head}`,
        "--jq",
        ".sha",
      ]),
    };
  } catch (error) {
    // GitHub can carry a merge out and still answer with an error: trust the pull request's state.
    const state = mergedAs(number);
    return state === ""
      ? {
          refused: ghSaid(
            error instanceof Error ? error.message : String(error)
          ),
        }
      : { sha: state };
  }
};

const startCiOnMain = (): boolean =>
  attempt("gh", ["workflow", "run", "ci.yml", "--ref", "main"]);

/** Whether a queue entry is a writer's current approval of exactly this head. */
const approves = (queued: Candidate["queued"], head: string): boolean =>
  queued.kind === "by-writer" && queued.head === head;

const JobSchema = Schema.Struct({
  conclusion: Schema.NullOr(Schema.String),
  name: Schema.String,
  status: Schema.String,
});
const decodeJob = Schema.decodeUnknownSync(Schema.fromJsonString(JobSchema));

/** The newest attempt of every job of this run; empty when GitHub did not list them. */
const runJobs = (runId: string): readonly Job[] => {
  try {
    return api([
      "--paginate",
      `repos/${repo()}/actions/runs/${runId}/jobs?filter=latest&per_page=100`,
      "--jq",
      ".jobs[] | {name, status, conclusion}",
    ])
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => decodeJob(line));
  } catch (error) {
    console.log(
      `Listing this run's jobs failed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`
    );
    return [];
  }
};

/** A pull request of the train as finish weighs it: where it stands in the train, and what proved it. */
interface InTrain {
  readonly pull: TrainPull;
  readonly prefix: number;
  readonly ahead: readonly number[];
  readonly runUrl: string;
}

/** afterProof on the pull request as it is now. `base` is the commit main must be on for it. */
const verdictOn = (
  { ahead, prefix, pull, runUrl }: InTrain,
  proved: string,
  base: string,
  mainNow: () => string
): ReturnType<typeof afterProof> => {
  const now = decodeFinishPull(
    run("gh", [
      "pr",
      "view",
      String(pull.number),
      "--json",
      "baseRefName,headRefOid,labels,state",
    ])
  );
  return afterProof({
    ahead,
    base,
    baseNow: now.baseRefName,
    head: pull.head,
    headNow: now.headRefOid,
    mainNow: mainNow(),
    open: now.state === "OPEN",
    prefix,
    proved,
    // Still queued by the approval the proof started from: the label alone can be put back by
    // anyone who may label, so the writer's comment for this head is read again.
    queued:
      now.labels.some((label) => label.name === LABEL) &&
      approves(entryOf(pull.number).queued, pull.head),
    runUrl,
  });
};

/**
 * Whether any pull request merged in this run: set the moment GitHub says one did, so an error
 * after it cannot turn `landed` back to false (GitHub reads the last value an output was given).
 */
let mergedAny = false;

/**
 * Lands one pull request whose prefix passed, if main is still `expected`; the commit main is on
 * once it has, or undefined when the train stops here. It says on the pull request why not.
 */
const landOne = (one: InTrain, expected: string): string | undefined => {
  const { number, head, tree } = one.pull;
  const verdict = verdictOn(one, "success", expected, () =>
    api([`repos/${repo()}/git/ref/heads/main`, "--jq", ".object.sha"])
  );
  if (verdict.kind === "keep") {
    console.log(`#${number} stays queued: ${verdict.reason}`);
    return undefined;
  }
  if (verdict.kind === "bounce") {
    bounce(number, verdict.reason);
    return undefined;
  }
  let merged: ReturnType<typeof merge>;
  try {
    merged = merge(number, head);
  } catch {
    // Neither the merge nor three reads of the pull request answered: it may have landed.
    startCiOnMain();
    comment(
      number,
      `GitHub did not answer whether this merged; CI runs on main's tip (${one.runUrl}). If it is still open, queue it again.`
    );
    return undefined;
  }
  if ("refused" in merged) {
    if (refusalPasses(merged.refused)) {
      console.log(
        `#${number} stays queued: GitHub refused the merge for now (${merged.refused.split("\n")[0]}); it is proved again`
      );
    } else {
      bounce(number, `GitHub refused the merge: ${quoted(merged.refused)}`);
    }
    return undefined;
  }
  unqueue(number);
  // From here on it has landed: whatever fails, it is said, CI is started when in doubt, and the
  // README job still runs.
  mergedAny = true;
  output({ landed: "true" });
  let landedTree = "";
  try {
    landedTree = api([
      `repos/${repo()}/git/commits/${merged.sha}`,
      "--jq",
      ".tree.sha",
    ]);
  } catch {
    landedTree = "";
  }
  console.log(`#${number} landed as ${merged.sha}`);
  const where = `${quoted(prefixLabel(one.prefix))} of ${one.runUrl}`;
  if (landedTree === tree) {
    comment(
      number,
      `Landed as ${merged.sha}: CI passed on it rebased onto main's ${short(expected)} (${where}).`
    );
    return merged.sha;
  }
  // Main moved between the last look and the merge, or its tree could not be read: what landed
  // may not be what CI ran on, so the rest of the train, proved on top of it, stops here.
  const started = startCiOnMain();
  comment(
    number,
    `Landed as ${merged.sha}, but its tree could not be matched to the one CI passed (${where}): main moved while it merged, or GitHub did not answer; ${started ? "CI runs on main's tip now" : "starting CI on main's tip failed, so start it by hand: gh workflow run ci.yml --ref main"}. The rest of this train stays queued.`
  );
  return undefined;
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

/** Whether the lander starts again after finish, and with what train (undefined: land.yml's default). */
type Restart =
  | { readonly again: false }
  | { readonly again: true; readonly train?: number };

/**
 * What becomes of the pull request right after those that merged: it leaves the queue when it broke
 * its prefix (breaker), and otherwise stays, said on the run. Whether the lander should start again.
 */
const settleNext = (
  verdict: TrainVerdict,
  landed: number,
  base: string,
  inTrain: (index: number) => InTrain | undefined
): boolean => {
  const { next } = verdict;
  if (next === undefined) {
    return true;
  }
  const one = inTrain(next.index);
  if (next.outcome === "missing") {
    // A lander that cannot read its own proof would prove the same train again and again: it
    // says so on the run, and starts again only when the train moved the queue.
    console.log(
      `::error::GitHub did not settle ${prefixLabel(next.index + 1)} of this run, so #${one?.pull.number} and those after it stay queued`
    );
    if (landed === 0) {
      process.exitCode = 1;
    }
    return landed > 0;
  }
  if (breaker(verdict, landed) === undefined || one === undefined) {
    console.log(
      `#${one?.pull.number} stays queued: its prefix did not pass, but not every pull request ahead of it landed, so the next train proves it again`
    );
    return true;
  }
  // Proved on main's tip the train started from with those ahead of it; main is not asked, since a
  // failed proof is decided before main's tip matters.
  const failed = verdictOn(
    one,
    next.outcome === "cancelled" ? "cancelled" : "failure",
    base,
    () => base
  );
  if (failed.kind === "bounce") {
    bounce(one.pull.number, failed.reason);
  }
  if (failed.kind === "keep") {
    console.log(`#${one.pull.number} stays queued: ${failed.reason}`);
  }
  return true;
};

/** Lands what the train proved; whether the lander should start again, and with what train. */
const finish = (): Restart => {
  const train = givenTrain();
  const runId = given("GITHUB_RUN_ID", /^\d+$/u);
  const runUrl = given("LAND_RUN_URL", /^https:\/\/github\.com\/[\w./-]+$/u);
  const proved = given("LAND_PROVED", /^[a-z_]+$/u);
  for (const [index] of train.pulls.entries()) {
    attempt("gh", [
      "api",
      "-X",
      "DELETE",
      `repos/${repo()}/git/refs/heads/${trainBranch(runId, index + 1)}`,
    ]);
  }
  const reading = prefixOutcomes(runJobs(runId), train.pulls.length, proved);
  if (reading.kind === "unreadable") {
    // Nothing lands or bounces on a proof nobody can read. A train of one is read from the matrix's
    // result alone, so the next run takes one and the queue keeps moving.
    console.log(
      `::error::This run's prefixes could not be read (${reading.reason}), so nothing lands or leaves the queue from it; the next run takes a train of one`
    );
    output({ landed: "false" });
    return { again: true, train: TRAIN_WHEN_UNREADABLE };
  }
  const { outcomes } = reading;
  console.log(
    `Prefixes: ${outcomes.map((outcome, index) => `${prefixLabel(index + 1)} ${outcome}`).join(", ")}`
  );
  const verdict = trainVerdict(outcomes);
  const inTrain = (index: number): InTrain | undefined => {
    const pull = train.pulls[index];
    return pull === undefined
      ? undefined
      : {
          ahead: train.pulls.slice(0, index).map((each) => each.number),
          prefix: index + 1,
          pull,
          runUrl,
        };
  };
  let expected = train.base;
  let landed = 0;
  while (landed < verdict.merge) {
    const one = inTrain(landed);
    let next: string | undefined;
    // An error here must not lose what landed before it: the train stops, the rest stays queued,
    // and `landed` still says true for the README job.
    try {
      next = one === undefined ? undefined : landOne(one, expected);
    } catch (error) {
      console.log(
        `::error::Landing #${one?.pull.number} failed, so the train stops here: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`
      );
    }
    if (next === undefined) {
      break;
    }
    expected = next;
    landed += 1;
  }
  // landOne says `landed=true` itself the moment a merge goes through, even one it then failed
  // after; this says false only for a run where nothing merged.
  if (!mergedAny) {
    output({ landed: "false" });
  }
  return { again: settleNext(verdict, landed, train.base, inTrain) };
};

if (import.meta.main) {
  const [step] = process.argv.slice(2);
  if (step === "pick") {
    pick();
  } else if (step === "finish") {
    let restart: Restart = { again: true };
    try {
      restart = finish();
    } finally {
      // Whatever happened to this train, the rest of the queue goes on.
      if (restart.again) {
        again(restart.train);
      }
    }
  } else {
    console.error("Usage: node scripts/lander.ts pick|finish");
    process.exitCode = 2;
  }
}
