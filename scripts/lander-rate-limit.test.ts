import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, test } from "vitest";

import { BY_HAND_CHECK } from "./land-decision.ts";
import { ALL_GREEN } from "./lander-decision.ts";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const RESET_AT = Math.floor(Date.parse("2026-12-18T15:30:00Z") / 1000);
const PENDING_LANDING = {
  base: BASE,
  number: 7,
  prefix: 1,
  runUrl: "https://github.com/owner/repo/actions/runs/77",
  sha: "e".repeat(40),
  tree: "d".repeat(40),
};
const PENDING_LANDING_NOTE = `#7 merged as ${PENDING_LANDING.sha}; checking the landed tree and posting its landing comment is pending. ${JSON.stringify(PENDING_LANDING)}`;

const fakeGh = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const joined = args.join(" ");
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + "\n");

const included = args[0] === "api" && args.includes("--include");
const success = (body = "") => {
  if (included) {
    const commentPost = joined.includes("/issues/7/comments") && args.includes("-f");
    const treeRead = joined.includes("git/commits/");
    const exhaustsComment = process.env.FAKE_GH_MODE === "finish-comment-zero" && commentPost;
    const exhaustsTree = process.env.FAKE_GH_MODE === "finish-tree-zero" && treeRead;
    const remaining = exhaustsComment || exhaustsTree ? "0" : process.env.FAKE_REMAINING;
    process.stdout.write("HTTP/2.0 200 OK\nX-RateLimit-Remaining: " + remaining + "\nX-RateLimit-Reset: " + process.env.FAKE_RESET_AT + "\n\n");
  }
  process.stdout.write(body);
};
const unavailable = () => {
  process.stderr.write("gh: Internal Server Error (HTTP 500)\n");
  process.exitCode = 1;
};
const limited = (includeHeaders = true) => {
  if (includeHeaders) {
    process.stdout.write("HTTP/2.0 403 Forbidden\nX-RateLimit-Remaining: 0\nX-RateLimit-Reset: " + process.env.FAKE_RESET_AT + "\n\n");
  }
  process.stdout.write("{\"message\":\"API rate limit exceeded\",\"status\":\"403\"}\n");
  process.stderr.write("gh: API rate limit exceeded for installation (HTTP 403)\n");
  process.exitCode = 1;
};
const comment = JSON.stringify({
  id: 1,
  at: process.env.FAKE_COMMENT_TIME,
  updatedAt: process.env.FAKE_COMMENT_TIME,
  body: "Queued to land at " + process.env.FAKE_HEAD + ".",
  by: "owner",
});

if ([
  "pick",
  "pick-zero",
  "pick-pending-landing",
  "pick-pending-landing-forged-open",
  "pick-pending-landing-forged-sha",
  "pick-duplicate",
].includes(process.env.FAKE_GH_MODE)) {
  if (joined.includes("rate_limit")) {
    success(process.env.FAKE_RESET_AT);
  } else if (joined.includes("actions/workflows/land.yml/runs?branch=main&per_page=100")) {
    success(JSON.stringify({ id: 76, displayTitle: "Land 9001 attempt 2", status: "completed" }) + "\n");
  } else if (joined.includes("actions/workflows/land.yml/runs?branch=main&status=completed")) {
    if (
      [
        "pick-pending-landing",
        "pick-pending-landing-forged-open",
        "pick-pending-landing-forged-sha",
      ].includes(process.env.FAKE_GH_MODE)
    ) {
      success(JSON.stringify({
        id: 76,
        conclusion: "failure",
        event: "schedule",
        path: ".github/workflows/land.yml",
        headBranch: "main",
        updatedAt: process.env.FAKE_COMMENT_TIME,
        repository: "owner/repo",
        headRepository: "owner/repo",
      }) + "\n");
    } else {
      success("");
    }
  } else if (joined.includes("actions/runs/76/jobs")) {
    success(JSON.stringify({ id: 760, name: "finish", conclusion: "failure", completedAt: process.env.FAKE_COMMENT_TIME, runAttempt: 1 }) + "\n");
  } else if (joined.includes("check-runs/760/annotations")) {
    success(JSON.stringify({ title: "Lander unsaid landing", message: process.env.FAKE_LANDING_NOTE }) + "\n");
  } else if (joined.includes("issues?labels=")) {
    if ([
      "pick-pending-landing",
      "pick-pending-landing-forged-open",
      "pick-pending-landing-forged-sha",
      "pick-duplicate",
    ].includes(process.env.FAKE_GH_MODE)) {
      success("");
    } else {
      success(JSON.stringify({ number: 1, state: "open", updatedAt: process.env.FAKE_COMMENT_TIME }) + "\n");
    }
  } else if (joined.includes("actions/workflows/land.yml/runs?")) {
    success("");
  } else if (joined.includes("/issues/1/comments?")) {
    success(comment + "\n");
  } else if (joined.includes("/issues/7/comments?")) {
    success("");
  } else if (joined.includes("git/commits/")) {
    success(process.env.FAKE_TREE);
  } else if (joined.includes("/issues/7/comments") && args.includes("-f")) {
    success("");
  } else if (joined.includes("collaborators/owner/permission")) {
    success("admin");
  } else if (args[0] === "pr" && joined.includes("view")) {
    if (process.env.FAKE_GH_MODE.startsWith("pick-pending-landing")) {
      success(JSON.stringify({
        state: process.env.FAKE_LANDING_STATE,
        mergeCommit: process.env.FAKE_LANDING_MERGE_SHA,
      }));
    } else {
      limited(false);
    }
  } else {
    success("");
  }
} else {
  if (joined.includes("git/refs/heads/land-queue/train-77-1")) {
    success("");
  } else if (joined.includes("actions/runs/77/jobs")) {
    if (process.env.FAKE_GH_MODE === "finish-read") {
      limited();
    } else {
      success(process.env.FAKE_JOBS + "\n");
    }
  } else if (joined.includes("issues?labels=")) {
    if (["finish-again-read", "finish-unmatched-comment-again-read"].includes(process.env.FAKE_GH_MODE)) {
      limited();
    } else if (process.env.FAKE_GH_MODE === "finish-again-dispatch") {
      success(JSON.stringify({ number: 8, state: "open", updatedAt: process.env.FAKE_COMMENT_TIME }) + "\n");
    } else {
      success("");
    }
  } else if (
    process.env.FAKE_GH_MODE === "finish-again-dispatch" &&
    joined.includes("actions/workflows/land.yml/dispatches")
  ) {
    limited();
  } else if (joined.includes("/issues/7/comments?")) {
    success(comment + "\n");
  } else if (joined.includes("collaborators/owner/permission")) {
    success("admin");
  } else if (args[0] === "pr" && joined.includes("state,mergeCommit")) {
    if (process.env.FAKE_GH_MODE === "finish-merge-ci-limit") {
      unavailable();
    } else if (process.env.FAKE_GH_MODE === "finish-merge-confirmed-ci-limit") {
      success(JSON.stringify({
        state: "MERGED",
        mergeCommit: process.env.FAKE_MERGE_SHA,
      }));
    } else {
      limited(false);
    }
  } else if (
    [
      "finish-merge",
      "finish-merge-ci-limit",
      "finish-merge-confirmed-ci-limit",
    ].includes(process.env.FAKE_GH_MODE) &&
    joined.includes("actions/workflows/ci.yml/dispatches")
  ) {
    limited();
  } else if (args[0] === "pr" && joined.includes("baseRefName,headRefOid,state")) {
    success(JSON.stringify({ baseRefName: "main", headRefOid: process.env.FAKE_HEAD, state: "OPEN" }));
  } else if (joined.includes("git/ref/heads/main")) {
    success(process.env.FAKE_BASE);
  } else if (joined.includes("pulls/7/merge")) {
    if (process.env.FAKE_GH_MODE === "finish-merge-ci-limit") {
      unavailable();
    } else if (["finish-again-read", "finish-again-dispatch", "finish-comment-zero", "finish-tree-zero", "finish-unmatched-comment-again-read"].includes(process.env.FAKE_GH_MODE)) {
      success(process.env.FAKE_MERGE_SHA);
    } else {
      limited();
    }
  } else if (joined.includes("git/commits/")) {
    success(process.env.FAKE_GH_MODE === "finish-unmatched-comment-again-read" ? "f".repeat(40) : process.env.FAKE_TREE);
  } else if (process.env.FAKE_GH_MODE === "finish-unmatched-comment-again-read" && joined.includes("/issues/7/comments") && args.includes("-f")) {
    unavailable();
  } else if (process.env.FAKE_GH_MODE === "finish-comment-zero" && joined.includes("/issues/7/comments") && args.includes("-f")) {
    success("");
  } else {
    success("");
  }
}
`;

const fakeGit = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("push")) {
  fs.appendFileSync(process.env.FAKE_GIT_LOG, JSON.stringify(args) + "\n");
  process.exit(0);
}
if (args.includes("ls-remote")) {
  process.stdout.write("a\trefs/heads/land-queue/old\n");
}
`;

interface LandRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface LandRunFixture {
  readonly directory: string;
  readonly run: LandRun;
}

type Scenario =
  | "pick"
  | "pick-zero"
  | "pick-pending-landing"
  | "pick-pending-landing-forged-open"
  | "pick-pending-landing-forged-sha"
  | "pick-duplicate"
  | "finish-read"
  | "finish-merge"
  | "finish-merge-ci-limit"
  | "finish-merge-confirmed-ci-limit"
  | "finish-again-read"
  | "finish-again-dispatch"
  | "finish-unmatched-comment-again-read"
  | "finish-comment-zero"
  | "finish-tree-zero";

const runLander = (
  step: "pick" | "finish",
  mode: Scenario,
  remaining = "4999"
): LandRunFixture => {
  const directory = mkdtempSync(path.join(tmpdir(), "lander-rate-limit-"));
  const bin = path.join(directory, "bin");
  mkdirSync(bin);
  const gh = path.join(bin, "gh");
  const git = path.join(bin, "git");
  writeFileSync(gh, fakeGh);
  writeFileSync(git, fakeGit);
  chmodSync(gh, 0o755);
  chmodSync(git, 0o755);

  const output = path.join(directory, "output");
  const summary = path.join(directory, "summary");
  const ghLog = path.join(directory, "gh-log");
  const gitLog = path.join(directory, "git-log");
  const eventPath = path.join(directory, "event.json");
  writeFileSync(output, "");
  writeFileSync(summary, "");
  writeFileSync(ghLog, "");
  writeFileSync(gitLog, "");
  if (mode === "pick-duplicate") {
    writeFileSync(
      eventPath,
      JSON.stringify({ workflow_run: { id: 9001, run_attempt: 2 } })
    );
  }
  const now = new Date().toISOString();
  const jobs = [
    {
      name: `prefix-1 / ${BY_HAND_CHECK}`,
      status: "completed",
      conclusion: "success",
    },
    {
      name: `prefix-1 / ${ALL_GREEN}`,
      status: "completed",
      conclusion: "success",
    },
  ];
  const environment = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
    FAKE_BASE: BASE,
    FAKE_COMMENT_TIME: now,
    FAKE_GH_LOG: ghLog,
    FAKE_GH_MODE: mode,
    FAKE_LANDING_NOTE: PENDING_LANDING_NOTE,
    FAKE_LANDING_STATE:
      mode === "pick-pending-landing-forged-open" ? "OPEN" : "MERGED",
    FAKE_LANDING_MERGE_SHA:
      mode === "pick-pending-landing-forged-sha"
        ? "f".repeat(40)
        : PENDING_LANDING.sha,
    FAKE_GIT_LOG: gitLog,
    FAKE_HEAD: HEAD,
    FAKE_JOBS: jobs.map((job) => JSON.stringify(job)).join("\n"),
    FAKE_MERGE_SHA: "e".repeat(40),
    FAKE_TREE: "d".repeat(40),
    FAKE_RESET_AT: String(RESET_AT),
    FAKE_REMAINING: remaining,
    GITHUB_OUTPUT: output,
    GITHUB_EVENT_NAME: mode === "pick-duplicate" ? "workflow_run" : "schedule",
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REPOSITORY: "owner/repo",
    GITHUB_RUN_ID: "77",
    GITHUB_STEP_SUMMARY: summary,
    LAND_FINISH_STARTED: String(Math.floor(Date.now() / 1000)),
    LAND_PROVED: "success",
    LAND_RUN_URL: "https://github.com/owner/repo/actions/runs/77",
    LAND_TRAIN: JSON.stringify({
      base: BASE,
      pulls: [
        {
          head: HEAD,
          number: 7,
          rebased: "c".repeat(40),
          tree: "d".repeat(40),
        },
      ],
    }),
  };
  const result = spawnSync(process.execPath, ["scripts/lander.ts", step], {
    cwd: process.cwd(),
    encoding: "utf-8",
    env: environment,
    timeout: 15_000,
  });
  return {
    directory,
    run: {
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
    },
  };
};

const cleanup = (directory: string): void => {
  rmSync(directory, { force: true, recursive: true });
};

const scenarios = new Map<Scenario, LandRunFixture>();

beforeAll(() => {
  scenarios.set("pick", runLander("pick", "pick"));
  scenarios.set("pick-zero", runLander("pick", "pick", "0"));
  scenarios.set(
    "pick-pending-landing",
    runLander("pick", "pick-pending-landing")
  );
  scenarios.set(
    "pick-pending-landing-forged-open",
    runLander("pick", "pick-pending-landing-forged-open")
  );
  scenarios.set(
    "pick-pending-landing-forged-sha",
    runLander("pick", "pick-pending-landing-forged-sha")
  );
  scenarios.set("pick-duplicate", runLander("pick", "pick-duplicate"));
  scenarios.set("finish-read", runLander("finish", "finish-read"));
  scenarios.set("finish-merge", runLander("finish", "finish-merge"));
  scenarios.set(
    "finish-merge-ci-limit",
    runLander("finish", "finish-merge-ci-limit")
  );
  scenarios.set(
    "finish-merge-confirmed-ci-limit",
    runLander("finish", "finish-merge-confirmed-ci-limit")
  );
  scenarios.set("finish-again-read", runLander("finish", "finish-again-read"));
  scenarios.set(
    "finish-again-dispatch",
    runLander("finish", "finish-again-dispatch")
  );
  scenarios.set(
    "finish-unmatched-comment-again-read",
    runLander("finish", "finish-unmatched-comment-again-read")
  );
  scenarios.set(
    "finish-comment-zero",
    runLander("finish", "finish-comment-zero")
  );
  scenarios.set("finish-tree-zero", runLander("finish", "finish-tree-zero"));
}, 30_000);

afterAll(() => {
  for (const fixture of scenarios.values()) {
    cleanup(fixture.directory);
  }
  scenarios.clear();
});

const scenario = (name: Scenario): LandRunFixture => {
  const fixture = scenarios.get(name);
  assert.ok(fixture, `scenario ${name} ran in beforeAll`);
  return fixture;
};

test("pick pauses on a rate limit before queue cleanup, comments, or a push", () => {
  const { directory, run } = scenario("pick");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::notice title=GitHub API rate limit::/u);
  const summary = readFileSync(path.join(directory, "summary"), "utf-8");
  assert.match(summary, /pick step paused/u);
  assert.match(summary, /2026-12-18T15:30:00\.000Z/u);
  const output = readFileSync(path.join(directory, "output"), "utf-8");
  assert.match(output, /paused=true/u);
  assert.doesNotMatch(output, /unsaid=true/u);
  assert.doesNotMatch(output, /train=|prefixes=|landed=true/u);
  assert.equal(readFileSync(path.join(directory, "git-log"), "utf-8"), "");
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /rate_limit/u);
  assert.doesNotMatch(calls, /-f.*body=|workflow run/u);
});

test("pick pauses when a successful API response reports no remaining calls", () => {
  const { directory, run } = scenario("pick-zero");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::notice title=GitHub API rate limit::/u);
  const summary = readFileSync(path.join(directory, "summary"), "utf-8");
  assert.match(summary, /2026-12-18T15:30:00\.000Z/u);
  assert.match(
    readFileSync(path.join(directory, "output"), "utf-8"),
    /paused=true/u
  );
  assert.equal(readFileSync(path.join(directory, "git-log"), "utf-8"), "");
});

test("a queued duplicate workflow_run skips the queue scan after one cheap API read", () => {
  const { directory, run } = scenario("pick-duplicate");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /duplicate workflow_run 9001 attempt 2/u);
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8")
    .trim()
    .split("\n");
  assert.equal(calls.length, 1);
  assert.match(
    calls[0] ?? "",
    /actions\/workflows\/land\.yml\/runs\?branch=main&per_page=100/u
  );
  assert.doesNotMatch(calls.join("\n"), /issues\?labels=|\/comments\?/u);
});

test("pick retries a landing comment left by an earlier rate-limited finish", () => {
  const { directory, run } = scenario("pick-pending-landing");
  assert.equal(run.status, 0, run.stderr);
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /state,mergeCommit/u);
  assert.match(calls, /check-runs\/760\/annotations/u);
  assert.match(calls, /git\/commits\/e{40}/u);
  assert.match(calls, /issues\/7\/comments.*body=Landed as e{40}/u);
});

test("pick skips a forged landing note for a pull request that is still open", () => {
  const { directory, run } = scenario("pick-pending-landing-forged-open");
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stdout,
    /::notice title=Lander landing replay skipped::#7 is OPEN/u
  );
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /state,mergeCommit/u);
  assert.doesNotMatch(
    calls,
    /git\/commits\/e{40}|issues\/7\/comments.*body=Landed as/u
  );
});

test("pick skips a landing note whose SHA differs from the merged pull request", () => {
  const { directory, run } = scenario("pick-pending-landing-forged-sha");
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stdout,
    /::notice title=Lander landing replay skipped::#7 merged as f{40}, not the recorded e{40}/u
  );
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /state,mergeCommit/u);
  assert.doesNotMatch(
    calls,
    /git\/commits\/e{40}|issues\/7\/comments.*body=Landed as/u
  );
});

test("finish pauses on a rate limit while reading proof jobs", () => {
  const { directory, run } = scenario("finish-read");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::notice title=GitHub API rate limit::/u);
  const output = readFileSync(path.join(directory, "output"), "utf-8");
  assert.match(output, /paused=true/u);
  assert.doesNotMatch(output, /unsaid=true/u);
  assert.doesNotMatch(output, /landed=true/u);
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /actions\/runs\/77\/jobs/u);
  assert.doesNotMatch(calls, /pulls\/7\/merge|-f.*body=|workflow run/u);
});

test("finish reports a rate limit while the restart reads the queue", () => {
  const { directory, run } = scenario("finish-again-read");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::notice title=GitHub API rate limit::/u);
  assert.match(
    readFileSync(path.join(directory, "output"), "utf-8"),
    /paused=true/u
  );
  assert.match(
    readFileSync(path.join(directory, "summary"), "utf-8"),
    /finish step paused/u
  );
  assert.match(
    readFileSync(path.join(directory, "gh-log"), "utf-8"),
    /issues\?labels=/u
  );
});

test("finish reports a rate limit while dispatching its restart", () => {
  const { directory, run } = scenario("finish-again-dispatch");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::notice title=GitHub API rate limit::/u);
  assert.match(
    readFileSync(path.join(directory, "output"), "utf-8"),
    /paused=true/u
  );
  assert.match(
    readFileSync(path.join(directory, "summary"), "utf-8"),
    /finish step paused/u
  );
  assert.match(
    readFileSync(path.join(directory, "gh-log"), "utf-8"),
    /actions\/workflows\/land.yml\/dispatches/u
  );
});

test("a later pause preserves an earlier unsaid landing annotation", () => {
  const { directory, run } = scenario("finish-unmatched-comment-again-read");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::notice title=GitHub API rate limit::/u);
  assert.match(run.stdout, /::error title=Lander landed unmatched::/u);
  const output = readFileSync(path.join(directory, "output"), "utf-8");
  assert.match(output, /paused=true/u);
  assert.match(output, /unsaid=true/u);
  assert.doesNotMatch(output, /unsaid=false/u);
});

test("finish leaves a retryable landing note when reading the merged tree exhausts the API budget", () => {
  const { directory, run } = scenario("finish-tree-zero");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::notice title=GitHub API rate limit::/u);
  assert.match(run.stdout, /::error title=Lander unsaid landing::/u);
  const output = readFileSync(path.join(directory, "output"), "utf-8");
  assert.match(output, /landed=true/u);
  assert.match(output, /paused=true/u);
  assert.match(output, /unsaid=true/u);
  assert.doesNotMatch(
    readFileSync(path.join(directory, "gh-log"), "utf-8"),
    /issues\/7\/comments.*body=/u
  );
});

test("finish names a successful comment when its response exhausts the API budget", () => {
  const { directory, run } = scenario("finish-comment-zero");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::notice title=GitHub API rate limit::/u);
  assert.match(
    run.stdout,
    /Completed before pausing: posted a comment on #7\./u
  );
  const summary = readFileSync(path.join(directory, "summary"), "utf-8");
  assert.match(summary, /Completed before pausing: posted a comment on #7\./u);
  assert.match(
    readFileSync(path.join(directory, "gh-log"), "utf-8"),
    /issues\/7\/comments.*body=/u
  );
});

test("a confirmed merge with a rate-limited CI dispatch stays out of the README job", () => {
  const { directory, run } = scenario("finish-merge-confirmed-ci-limit");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::notice title=GitHub API rate limit::/u);
  const output = readFileSync(path.join(directory, "output"), "utf-8");
  assert.match(output, /paused=true/u);
  assert.match(output, /landed=false/u);
  assert.match(output, /unsaid=true/u);
  assert.doesNotMatch(output, /landed=true/u);
  assert.match(
    run.stdout,
    /::error title=Lander unsaid landing::#7 merged as e{40}/u
  );
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /pulls\/7\/merge/u);
  assert.match(calls, /state,mergeCommit/u);
  assert.match(calls, /actions\/workflows\/ci.yml\/dispatches/u);
  const summary = readFileSync(path.join(directory, "summary"), "utf-8");
  assert.match(summary, /#7 merged as e{40}/u);
  assert.match(summary, /CI on main was not dispatched/u);
  assert.match(summary, /gh workflow run ci.yml --ref main/u);
});

test("a rate-limited CI dispatch after an uncertain merge reports both unresolved outcomes", () => {
  const { directory, run } = scenario("finish-merge-ci-limit");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::notice title=GitHub API rate limit::/u);
  assert.match(
    readFileSync(path.join(directory, "output"), "utf-8"),
    /paused=true/u
  );
  assert.doesNotMatch(
    readFileSync(path.join(directory, "output"), "utf-8"),
    /landed=true/u
  );
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /pulls\/7\/merge/u);
  assert.match(calls, /state,mergeCommit/u);
  assert.match(calls, /actions\/workflows\/ci.yml\/dispatches/u);
  const summary = readFileSync(path.join(directory, "summary"), "utf-8");
  assert.match(summary, /merge and CI outcomes for #7 are unresolved/u);
  assert.match(summary, /[Cc]heck the pull request's merge state/u);
  assert.match(summary, /start CI with.*ci.yml --ref main/u);
});

test("a rate limit during merge and confirmation still dispatches CI without claiming landed", () => {
  const { directory, run } = scenario("finish-merge");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::notice title=GitHub API rate limit::/u);
  const output = readFileSync(path.join(directory, "output"), "utf-8");
  assert.match(output, /paused=true/u);
  assert.doesNotMatch(output, /landed=true/u);
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /pulls\/7\/merge/u);
  assert.match(calls, /state,mergeCommit/u);
  assert.match(calls, /actions\/workflows\/ci.yml\/dispatches/u);
  assert.doesNotMatch(calls, /issues\/7\/comments.*body=|workflow run/u);
  const summary = readFileSync(path.join(directory, "summary"), "utf-8");
  assert.match(summary, /merge and CI outcomes for #7 are unresolved/u);
  assert.match(summary, /[Cc]heck the pull request's merge state/u);
  assert.match(summary, /start CI with.*ci.yml --ref main/u);
});
