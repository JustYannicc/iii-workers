// The lander: lands queued pull requests one at a time, in GitHub Actions (.github/workflows/land.yml),
// so main only ever moves to a tree CI passed on. The `land` label lists a pull request in the queue;
// what queues it is a comment `Queued to land at <head>.` from someone who can write to the
// repository, naming its exact head. A push after that takes it out of the queue.
//   node scripts/lander.ts pick     the oldest ready pull request, rebased onto main's tip and pushed
//                                   to land-queue/<number> for CI; its facts go to $GITHUB_OUTPUT
//   node scripts/lander.ts finish   after CI on that commit: merge with GitHub's rebase pinned to the
//                                   proved head, or say on the pull request why not
// Both run from main's checkout with a token that can write. No code of the pull request runs here:
// the rebase happens in a throwaway worktree with hooks off, and CI runs it read-only.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";

import { decodePullRequest, short } from "./land-decision.ts";
import type { Candidate } from "./lander-decision.ts";
import {
  afterProof,
  canWrite,
  LABEL,
  queueBranch,
  queuedHead,
  queueOrder,
  quoted,
  readiness,
  refusalPasses,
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

/** The head rebased onto main's tip in a throwaway worktree, with hooks off. */
const rebase = (number: number, head: string, base: string): Rebased => {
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
      there(["rebase", "--quiet", base]);
    } catch {
      const files = there(["diff", "--name-only", "--diff-filter=U"])
        .split("\n")
        .filter((file) => file !== "");
      there(["rebase", "--abort"]);
      return { files, kind: "conflict" };
    }
    // GitHub refuses a push or a merge that changes a workflow made with the token this job has,
    // and a token that may is one whose pushes start workflows, the pull request's among them.
    // Every commit, not only the net change: GitHub refuses a push in which any commit touches one.
    const workflows = [
      ...new Set(
        there([
          "log",
          "--format=",
          "--name-only",
          `${base}..HEAD`,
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
    return tree === there(["rev-parse", `${base}^{tree}`])
      ? { kind: "empty" }
      : { commit, kind: "rebased", tree };
  } finally {
    attempt("git", [...NO_HOOKS, "worktree", "remove", "--force", folder]);
    rmSync(folder, { force: true, recursive: true });
  }
};

/** Proves one ready pull request, or none; returns whether it handed one to CI. */
const prove = (number: number, head: string): boolean => {
  git([
    "fetch",
    "--quiet",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
  ]);
  const base = git(["rev-parse", "origin/main"]);
  const rebased = rebase(number, head, base);
  if (rebased.kind === "moved") {
    console.log(`#${number} waits: its head moved since it was read`);
    return false;
  }
  if (rebased.kind === "conflict") {
    bounce(
      number,
      `it does not rebase onto main's ${short(base)} cleanly (${rebased.files.map(quoted).join(", ")}): rebase on main, resolve, push, and queue it again`
    );
    return false;
  }
  if (rebased.kind === "workflows") {
    bounce(
      number,
      `it changes GitHub workflows (${rebased.files.map(quoted).join(", ")}), which the lander's token can neither push nor merge: the maintainer merges it`
    );
    return false;
  }
  if (rebased.kind === "empty") {
    bounce(number, `every change of it is already on main's ${short(base)}`);
    return false;
  }
  git([
    "push",
    "--quiet",
    "--force",
    "origin",
    `${rebased.commit}:refs/heads/${queueBranch(number)}`,
  ]);
  console.log(
    `#${number}: ${short(head)} rebased onto main's ${short(base)} as ${short(rebased.commit)}; CI runs on it next`
  );
  output({
    base,
    head,
    number: String(number),
    rebased: rebased.commit,
    tree: rebased.tree,
  });
  return true;
};

/** Reads one queued pull request and proves it if it is ready; whether it went to CI. */
const tryOne = (number: number, queued: Candidate["queued"]): boolean => {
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
    return false;
  }
  const ready = readiness({
    checks: pull.statusCheckRollup,
    head: pull.headRefOid,
    isDraft: pull.isDraft,
    queued,
  });
  if (ready.kind === "bounce") {
    bounce(number, ready.reason);
    return false;
  }
  if (ready.kind === "wait") {
    console.log(`#${number} waits: ${ready.reason}`);
    return false;
  }
  return prove(number, pull.headRefOid);
};

const entryOf = (number: number): QueueEntry => {
  try {
    return queueOf(number);
  } catch {
    return { at: "", queued: { kind: "unknown" } };
  }
};

/** Starts the lander again while pull requests are queued; one waiting run is all GitHub keeps. */
const again = (): void => {
  try {
    if (queuedNumbers().length > 0) {
      attempt("gh", ["workflow", "run", "land.yml", "--ref", "main"]);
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

const pick = (): void => {
  if (!workflowsCurrent()) {
    console.log(
      "Main's workflows changed since this run started; the next run proves with them."
    );
    again();
    return;
  }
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
  for (const { by, number } of queued) {
    // One pull request that fails in a way nobody foresaw must not hold up the rest of the queue.
    try {
      if (tryOne(number, by)) {
        return;
      }
    } catch (error) {
      console.log(
        `#${number} is passed over this time: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`
      );
    }
  }
  console.log("No queued pull request is ready yet.");
};

const SHA = /^[0-9a-f]{40}$/u;

const given = (name: string, pattern: RegExp): string => {
  const value = process.env[name] ?? "";
  if (!pattern.test(value)) {
    throw new Error(`${name} is not set as expected`);
  }
  return value;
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

const finish = (): void => {
  const number = Number(given("LAND_NUMBER", /^\d+$/u));
  const head = given("LAND_HEAD", SHA);
  const base = given("LAND_BASE", SHA);
  const tree = given("LAND_TREE", SHA);
  const runUrl = given("LAND_RUN_URL", /^https:\/\/github\.com\/[\w./-]+$/u);
  const proved = given("LAND_PROVED", /^[a-z_]+$/u);
  const pull = decodeFinishPull(
    run("gh", [
      "pr",
      "view",
      String(number),
      "--json",
      "baseRefName,headRefOid,labels,state",
    ])
  );
  const verdict = afterProof({
    base,
    head,
    baseNow: pull.baseRefName,
    headNow: pull.headRefOid,
    mainNow: api([`repos/${repo()}/git/ref/heads/main`, "--jq", ".object.sha"]),
    open: pull.state === "OPEN",
    proved,
    // Still queued by the approval the proof started from: the label alone can be put back by
    // anyone who may label, so the writer's comment for this head is read again.
    queued:
      pull.labels.some((label) => label.name === LABEL) &&
      approves(entryOf(number).queued, head),
    runUrl,
  });
  attempt("gh", [
    "api",
    "-X",
    "DELETE",
    `repos/${repo()}/git/refs/heads/${queueBranch(number)}`,
  ]);
  if (verdict.kind === "keep") {
    console.log(`#${number} stays queued: ${verdict.reason}`);
    output({ landed: "false" });
    return;
  }
  if (verdict.kind === "bounce") {
    bounce(number, verdict.reason);
    output({ landed: "false" });
    return;
  }
  let merged: ReturnType<typeof merge>;
  try {
    merged = merge(number, head);
  } catch {
    // Neither the merge nor three reads of the pull request answered: it may have landed.
    startCiOnMain();
    comment(
      number,
      `GitHub did not answer whether this merged; CI runs on main's tip (${runUrl}). If it is still open, queue it again.`
    );
    output({ landed: "false" });
    return;
  }
  if ("refused" in merged) {
    if (refusalPasses(merged.refused)) {
      console.log(
        `#${number} stays queued: GitHub refused the merge for now (${merged.refused.split("\n")[0]}); it is proved again`
      );
    } else {
      bounce(number, `GitHub refused the merge: ${quoted(merged.refused)}`);
    }
    output({ landed: "false" });
    return;
  }
  unqueue(number);
  // From here on it has landed: whatever fails, it is said, CI is started when in doubt, and the
  // README job still runs.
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
  if (landedTree === tree) {
    comment(
      number,
      `Landed as ${merged.sha}: CI passed on it rebased onto main's ${short(base)} (${runUrl}).`
    );
  } else {
    // Main moved between the last look and the merge, or its tree could not be read: what landed
    // may not be what CI ran on.
    const started = startCiOnMain();
    comment(
      number,
      `Landed as ${merged.sha}, but its tree could not be matched to the one CI passed (${runUrl}): main moved while it merged, or GitHub did not answer; ${started ? "CI runs on main's tip now" : "starting CI on main's tip failed, so start it by hand: gh workflow run ci.yml --ref main"}.`
    );
  }
  console.log(`#${number} landed as ${merged.sha}`);
};

if (import.meta.main) {
  const [step] = process.argv.slice(2);
  if (step === "pick") {
    pick();
  } else if (step === "finish") {
    try {
      finish();
    } finally {
      // Whatever happened to this one, the rest of the queue goes on.
      again();
    }
  } else {
    console.error("Usage: node scripts/lander.ts pick|finish");
    process.exitCode = 2;
  }
}
