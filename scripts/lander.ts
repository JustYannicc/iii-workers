// The lander: lands queued pull requests one at a time, in GitHub Actions (.github/workflows/land.yml),
// so main only ever moves to a tree CI passed on. A pull request is queued by the `land` label
// (`pnpm land <number>` adds it); a label counts only when someone who can write to the repository
// added it.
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
import {
  afterProof,
  canWrite,
  LABEL,
  queueBranch,
  queueOrder,
  readiness,
} from "./lander-decision.ts";

const run = (command: string, args: readonly string[], cwd?: string): string =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

// Every git call runs with hooks off: a hook in the pull request's tree (core.hooksPath is a
// path inside the working tree) would otherwise run its code with this job's token.
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"] as const;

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

const unqueue = (number: number): void => {
  attempt("gh", [
    "api",
    "-X",
    "DELETE",
    `repos/${repo()}/issues/${number}/labels/${LABEL}`,
  ]);
};

const bounce = (number: number, reason: string): void => {
  console.log(`#${number} leaves the queue: ${reason}`);
  unqueue(number);
  comment(number, `Not landed: ${reason}.`);
};

const Issue = Schema.Struct({
  number: Schema.Int,
  pull_request: Schema.optional(Schema.Unknown),
});
const decodeIssues = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Issue))
);

const Labeled = Schema.Struct({ at: Schema.String, by: Schema.String });
const decodeLabeled = Schema.decodeUnknownSync(Schema.fromJsonString(Labeled));

/** The open pull requests with the label. */
const queuedNumbers = (): number[] =>
  decodeIssues(
    api([`repos/${repo()}/issues?labels=${LABEL}&state=open&per_page=100`])
  )
    .filter((issue) => issue.pull_request !== undefined)
    .map((issue) => issue.number);

/** When the label was last added to a pull request, and by whom. */
const lastLabeled = (number: number): { at: string; by: string } => {
  const pages = api([
    "--paginate",
    `repos/${repo()}/issues/${number}/events?per_page=100`,
    "--jq",
    `[.[] | select(.event == "labeled" and .label.name == "${LABEL}") | {at: .created_at, by: (.actor.login // "")}] | last`,
  ])
    .split("\n")
    .filter((line) => line !== "" && line !== "null");
  const last = pages.at(-1);
  return last === undefined ? { at: "", by: "" } : decodeLabeled(last);
};

const permissionOf = (login: string): string => {
  if (!/^[\w-]+(?:\[bot\])?$/u.test(login)) {
    return "none";
  }
  try {
    return api([
      `repos/${repo()}/collaborators/${login}/permission`,
      "--jq",
      ".permission",
    ]);
  } catch {
    return "none";
  }
};

type Rebased =
  | { readonly kind: "rebased"; readonly commit: string; readonly tree: string }
  | { readonly kind: "conflict"; readonly files: readonly string[] }
  | { readonly kind: "empty" }
  | { readonly kind: "moved" };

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
      `it does not rebase onto main's ${short(base)} cleanly (${rebased.files.join(", ")}): rebase on main, resolve, push, and queue it again`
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

const pick = (): void => {
  const queued = queueOrder(
    queuedNumbers().map((number) => {
      const { at, by } = lastLabeled(number);
      return { by, labeledAt: at, number };
    })
  );
  if (queued.length === 0) {
    console.log("Nothing is queued.");
    return;
  }
  for (const { by, number } of queued) {
    const pull = decodePullRequest(
      run("gh", [
        "pr",
        "view",
        String(number),
        "--json",
        "headRefOid,isDraft,state,statusCheckRollup",
      ])
    );
    const ready = readiness({
      checks: pull.statusCheckRollup,
      isDraft: pull.isDraft,
      labeledBy: by,
      labelerCanWrite: canWrite(permissionOf(by)),
    });
    if (ready.kind === "bounce") {
      bounce(number, ready.reason);
    } else if (ready.kind === "wait") {
      console.log(`#${number} waits: ${ready.reason}`);
    } else if (prove(number, pull.headRefOid)) {
      return;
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
  headRefOid: Schema.String,
  labels: Schema.Array(Schema.Struct({ name: Schema.String })),
  state: Schema.String,
});
const decodeFinishPull = Schema.decodeUnknownSync(
  Schema.fromJsonString(FinishPull)
);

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
    const state = run("gh", [
      "pr",
      "view",
      String(number),
      "--json",
      "state,mergeCommit",
      "--jq",
      'if .state == "MERGED" then .mergeCommit.oid else "" end',
    ]);
    return state === ""
      ? { refused: error instanceof Error ? error.message : String(error) }
      : { sha: state };
  }
};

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
      "headRefOid,labels,state",
    ])
  );
  const verdict = afterProof({
    base,
    head,
    headNow: pull.headRefOid,
    mainNow: api([`repos/${repo()}/git/ref/heads/main`, "--jq", ".object.sha"]),
    open: pull.state === "OPEN",
    proved,
    queued: pull.labels.some((label) => label.name === LABEL),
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
  const merged = merge(number, head);
  if ("refused" in merged) {
    bounce(number, `GitHub refused the merge: ${merged.refused}`);
    output({ landed: "false" });
    return;
  }
  unqueue(number);
  const landedTree = api([
    `repos/${repo()}/git/commits/${merged.sha}`,
    "--jq",
    ".tree.sha",
  ]);
  if (landedTree === tree) {
    comment(
      number,
      `Landed as ${merged.sha}: CI passed on it rebased onto main's ${short(base)} (${runUrl}).`
    );
  } else {
    // Main moved between the last look and the merge, so what landed is not what CI ran on.
    attempt("gh", ["workflow", "run", "ci.yml", "--ref", "main"]);
    comment(
      number,
      `Landed as ${merged.sha}, but main moved while it merged, so its tree differs from the one CI passed (${runUrl}); CI runs on main's tip now.`
    );
  }
  console.log(`#${number} landed as ${merged.sha}`);
  output({ landed: "true" });
};

/** Starts the lander again while pull requests are queued; one waiting run is all GitHub keeps. */
const again = (): void => {
  if (queuedNumbers().length > 0) {
    attempt("gh", ["workflow", "run", "land.yml", "--ref", "main"]);
  }
};

if (import.meta.main) {
  const [step] = process.argv.slice(2);
  if (step === "pick") {
    pick();
  } else if (step === "finish") {
    finish();
    again();
  } else {
    console.error("Usage: node scripts/lander.ts pick|finish");
    process.exitCode = 2;
  }
}
