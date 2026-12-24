import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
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
const MERGE_SHA = "c".repeat(40);
const MERGE_TREE = "d".repeat(40);
const RESET_AT = Math.floor(Date.parse("2026-12-18T15:30:00Z") / 1000);
const PENDING_LANDING = {
  base: BASE,
  number: 7,
  prefix: 1,
  runUrl: "https://github.com/owner/repo/actions/runs/77",
  sha: MERGE_SHA,
  tree: MERGE_TREE,
};
const PENDING_LANDING_NOTE = `#7 merged as ${MERGE_SHA}; checking the landed tree and posting its landing comment is pending. ${JSON.stringify(PENDING_LANDING)}`;

const fakeGh = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const joined = args.join(" ");
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + "\n");

const included = args[0] === "api" && args.includes("--include");
const success = (body = "", hasNextPage = false) => {
  if (included) {
    const commentPost = joined.includes("/issues/7/comments") && args.includes("-f");
    const treeRead = joined.includes("git/commits/");
    const exhaustsComment = process.env.FAKE_GH_MODE === "finish-comment-zero" && commentPost;
    const exhaustsTree = process.env.FAKE_GH_MODE === "finish-tree-zero" && treeRead;
    const remaining = exhaustsComment || exhaustsTree ? "0" : process.env.FAKE_REMAINING;
    const nextPage = hasNextPage
      ? "Link: <https://api.github.com/repos/owner/repo?page=2>; rel=\"next\"\n"
      : "";
    process.stdout.write("HTTP/2.0 200 OK\nX-RateLimit-Remaining: " + remaining + "\nX-RateLimit-Reset: " + process.env.FAKE_RESET_AT + "\n" + nextPage + "\n");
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

if (process.env.FAKE_GH_MODE === "pick-duplicate") {
  if (joined.includes("actions/workflows/land.yml/runs?branch=main&per_page=100")) {
    success(JSON.stringify({ id: 76, displayTitle: "Land 9001 attempt 2" }) + "\n");
  } else {
    success("");
  }
} else if (
  [
    "pick-pending-landing",
    "pick-pending-landing-forged-open",
    "pick-pending-landing-forged-sha",
    "pick-invalidated-last-queue",
    "pick-expired-landing",
  ].includes(process.env.FAKE_GH_MODE)
) {
  if (joined.includes("graphql")) {
    success(process.env.FAKE_PULLS);
  } else if (joined.includes("collaborators/owner/permission")) {
    if (process.env.FAKE_GH_MODE === "pick-unknown-permission") {
      unavailable();
    } else {
      success("admin");
    }
  } else if (joined.includes("actions/workflows/land.yml/runs?")) {
    const pendingRun = {
      id: 76,
      conclusion: "failure",
      createdAt: process.env.FAKE_RUN_CREATED_AT,
      event: "schedule",
      path: ".github/workflows/land.yml",
      headBranch: "main",
      headRepository: "owner/repo",
      repository: "owner/repo",
      checkSuiteId: 770,
      runStartedAt: process.env.FAKE_RUN_CREATED_AT,
      updatedAt: process.env.FAKE_RUN_CREATED_AT,
    };
    const earlierRun = {
      ...pendingRun,
      checkSuiteId: 769,
      createdAt: process.env.FAKE_PRE_QUEUE_RUN_CREATED_AT,
      id: 75,
      runStartedAt: process.env.FAKE_PRE_QUEUE_RUN_CREATED_AT,
      updatedAt: process.env.FAKE_PRE_QUEUE_RUN_CREATED_AT,
    };
    success(
      (process.env.FAKE_GH_MODE === "pick-expired-landing"
        ? [earlierRun, pendingRun]
            .map((run) => JSON.stringify(run))
            .join("\n")
        : JSON.stringify(pendingRun)) + "\n"
    );
  } else if (joined.includes("check-suites/770/check-runs")) {
    success(JSON.stringify({
      id: 780,
      name: "finish",
      status: "completed",
      conclusion: "failure",
      startedAt: process.env.FAKE_COMMENT_TIME,
      completedAt: process.env.FAKE_COMMENT_TIME,
      annotationsCount: ["pick-invalidated-last-queue", "pick-expired-landing"].includes(process.env.FAKE_GH_MODE) ? 2 : 1,
    }) + "\n");
  } else if (joined.includes("check-runs/780/annotations")) {
    const annotations =
      ["pick-invalidated-last-queue", "pick-expired-landing"].includes(
        process.env.FAKE_GH_MODE
      )
        ? [
            JSON.stringify({
              title: "Lander verdict",
              message: process.env.FAKE_VERDICT_NOTE,
            }),
            JSON.stringify({
              title: "Lander unsaid landing",
              message: process.env.FAKE_LANDING_NOTE,
            }),
          ].join("\n")
        : JSON.stringify({
            title: "Lander unsaid landing",
            message: process.env.FAKE_LANDING_NOTE,
          });
    success(annotations + "\n");
  } else if (args[0] === "pr" && joined.includes("view")) {
    success(JSON.stringify({
      state: process.env.FAKE_LANDING_STATE,
      mergeCommit: process.env.FAKE_LANDING_MERGE_SHA,
    }));
  } else if (joined.includes("/issues/7/comments?")) {
    success("");
  } else if (joined.includes("git/commits/" + process.env.FAKE_MERGE_SHA)) {
    success(process.env.FAKE_MERGE_TREE);
  } else if (joined.includes("/issues/7/comments") && args.includes("-f")) {
    success("");
  } else {
    success("");
  }
} else if (
  process.env.FAKE_GH_MODE === "pick-batch" ||
  process.env.FAKE_GH_MODE === "pick-paginated" ||
  process.env.FAKE_GH_MODE === "pick-empty-history" ||
  process.env.FAKE_GH_MODE === "pick-empty-stale-history" ||
  process.env.FAKE_GH_MODE === "pick-unknown-permission" ||
  process.env.FAKE_GH_MODE === "pick-queued" ||
  process.env.FAKE_GH_MODE === "pick-many-checks" ||
  process.env.FAKE_GH_MODE === "pick-unknown-and-confirmed" ||
  process.env.FAKE_GH_MODE === "pick-reread-unknown" ||
  process.env.FAKE_GH_MODE === "pick-history"
) {
  if (joined.includes("graphql")) {
    const cursor = args.find((argument) =>
      argument.startsWith("endCursor=")
    );
    const page =
      cursor === "endCursor=Y3Vyc29yLTE="
        ? process.env.FAKE_PULLS_NEXT
        : cursor === "endCursor=Y3Vyc29yLTI="
          ? process.env.FAKE_PULLS_LAST
          : cursor === "endCursor=Y3Vyc29yLTM="
            ? process.env.FAKE_PULLS_EXTRA
            : process.env.FAKE_PULLS;
    success(page);
  } else if (
    ["pick-unknown-and-confirmed", "pick-reread-unknown"].includes(
      process.env.FAKE_GH_MODE
    ) &&
    joined.includes("/issues/1/comments?")
  ) {
    unavailable();
  } else if (joined.includes("collaborators/owner/permission")) {
    if (process.env.FAKE_GH_MODE === "pick-unknown-permission") {
      unavailable();
    } else {
      success("admin");
    }
  } else if (joined.includes("actions/workflows/land.yml/runs?")) {
    success(process.env.FAKE_RUNS);
  } else if (joined.includes("check-suites/")) {
    if (process.env.FAKE_GH_MODE === "pick-history") {
      const suiteId = Number(joined.match(/check-suites\/(\d+)/u)?.[1]);
      const first = suiteId * 10;
      const annotated = suiteId === 4000;
      success(
        [
          JSON.stringify({
            id: first + 1,
            name: "pick",
            status: "completed",
            conclusion: "cancelled",
            startedAt: process.env.FAKE_COMMENT_TIME,
            completedAt: process.env.FAKE_COMMENT_TIME,
            annotationsCount: 0,
          }),
          JSON.stringify({
            id: first + 2,
            name: "finish",
            status: "completed",
            conclusion: "cancelled",
            startedAt: process.env.FAKE_COMMENT_TIME,
            completedAt: process.env.FAKE_COMMENT_TIME,
            annotationsCount: annotated ? 101 : 0,
          }),
        ].join("\n")
      );
    } else {
      success(process.env.FAKE_CHECK_RUNS);
    }
  } else if (
    process.env.FAKE_GH_MODE === "pick-history" &&
    joined.includes("/check-runs/40002/annotations?")
  ) {
    const annotation = JSON.stringify({
      title: "Lander verdict",
      message: "#99 at " + process.env.FAKE_HEAD + ": a prior verdict",
    });
    success(annotation + "\n", !args.some((argument) => argument.includes("page=2")));
  } else if (joined.includes("/commits/" + process.env.FAKE_HEAD + "/check-runs?")) {
    const checkRuns = process.env.FAKE_COMMIT_CHECK_RUNS.split("\n");
    const page = args.some((argument) => argument.includes("page=2")) ? 2 : 1;
    const start = (page - 1) * 100;
    success(checkRuns.slice(start, start + 100).join("\n"), page === 1 && checkRuns.length > 100);
  } else if (joined.includes("/commits/" + process.env.FAKE_HEAD + "/statuses?")) {
    success("");
  } else if (/\/issues\/\d+\/comments\?/u.test(joined)) {
    success(comment + "\n");
  } else if (args[0] === "pr" && joined.includes("view")) {
    success(
      JSON.stringify({
        baseRefName: "main",
        headRefOid: process.env.FAKE_HEAD,
        isDraft: false,
        state: "OPEN",
        statusCheckRollup: JSON.parse(process.env.FAKE_PULL_CHECKS || "[]"),
      })
    );
  } else {
    success("");
  }
} else if (process.env.FAKE_GH_MODE === "pick-no-prs") {
  success("");
} else if (process.env.FAKE_GH_MODE === "pick-zero") {
  success("{}");
} else if (process.env.FAKE_GH_MODE === "pick") {
  if (joined.includes("rate_limit")) {
    success(process.env.FAKE_RESET_AT);
  } else if (joined.includes("graphql")) {
    limited(false);
  } else if (joined.includes("issues?labels=")) {
    success(JSON.stringify({ number: 1, state: "open", updatedAt: process.env.FAKE_COMMENT_TIME }) + "\n");
  } else if (joined.includes("actions/workflows/land.yml/runs?")) {
    success("");
  } else if (joined.includes("/issues/1/comments?")) {
    success(comment + "\n");
  } else if (joined.includes("collaborators/owner/permission")) {
    success("admin");
  } else if (args[0] === "pr" && joined.includes("view")) {
    limited(false);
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
  } else if (joined.includes("pulls/7 --jq .stack.number")) {
    success("");
  } else if (args[0] === "pr" && joined.includes("baseRefName,headRefOid,isDraft,state")) {
    success(JSON.stringify({ baseRefName: "main", headRefOid: process.env.FAKE_HEAD, isDraft: false, state: "OPEN" }));
  } else if (joined.includes("repos/owner/repo/pulls/7 --jq")) {
    success(JSON.stringify({ baseRefName: "main", headRefName: "topic", headRefOid: process.env.FAKE_HEAD, headRepository: "owner/repo", stack: process.env.FAKE_GH_MODE.startsWith("finish-stacked") ? 5 : null, state: "open" }));
  } else if (joined.includes("/unstack") && process.env.FAKE_GH_MODE === "finish-stacked-refused") {
    process.stderr.write("gh: Validation Failed (HTTP 422)\n");
    process.exitCode = 1;
  } else if (joined.includes("/compare/")) {
    success("ahead");
  } else if (joined.includes("pulls?state=open&base=topic")) {
    success(process.env.FAKE_GH_MODE === "finish-stacked" ? JSON.stringify({ number: 8, head: process.env.FAKE_BASE }) + "\n" : "");
  } else if (joined.includes("git/ref/heads/main")) {
    success(process.env.FAKE_BASE);
  } else if (joined.includes("git/commits/" + process.env.FAKE_MERGE_SHA)) {
    success(process.env.FAKE_GH_MODE === "finish-unmatched-comment-again-read" ? "f".repeat(40) : process.env.FAKE_MERGE_TREE);
  } else if (joined.includes("pulls/7/merge")) {
    const log = fs.readFileSync(process.env.FAKE_GH_LOG, "utf8");
    if (process.env.FAKE_GH_MODE === "finish-stacked" && !log.includes("stacks/5/unstack")) {
      process.stderr.write("gh: Merging stacked PRs via this endpoint is not supported. (HTTP 403)\n");
      process.exitCode = 1;
    } else if (process.env.FAKE_GH_MODE === "finish-merge-ci-limit") {
      unavailable();
    } else if (
      [
        "finish-again-read",
        "finish-again-dispatch",
        "finish-comment-zero",
        "finish-stacked",
        "finish-success",
        "finish-tree-zero",
        "finish-unmatched-comment-again-read",
      ].includes(process.env.FAKE_GH_MODE)
    ) {
      success(process.env.FAKE_MERGE_SHA);
    } else {
      limited();
    }
  } else if (
    process.env.FAKE_GH_MODE === "finish-unmatched-comment-again-read" &&
    joined.includes("/issues/7/comments") &&
    args.includes("-f")
  ) {
    unavailable();
  } else if (
    process.env.FAKE_GH_MODE === "finish-comment-zero" &&
    joined.includes("/issues/7/comments") &&
    args.includes("-f")
  ) {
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
if (
  process.env.FAKE_GH_MODE === "pick-many-checks" ||
  process.env.FAKE_GH_MODE === "pick-unknown-and-confirmed"
) {
  const ref = args.at(-1);
  if (ref === "origin/main") process.stdout.write(process.env.FAKE_BASE);
  else if (ref === "refs/land/head^{commit}") process.stdout.write(process.env.FAKE_HEAD);
  else if (ref === "HEAD") process.stdout.write(process.env.FAKE_MERGE_SHA);
  else if (ref === "HEAD^{tree}") process.stdout.write(process.env.FAKE_MERGE_TREE);
  // A merge gives what the rebase gave.
  else if (args.includes("merge-tree")) process.stdout.write(process.env.FAKE_MERGE_TREE);
  else if (ref && ref.endsWith("^{tree}")) process.stdout.write("e".repeat(40));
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
  | "pick-batch"
  | "pick-paginated"
  | "pick-empty-history"
  | "pick-empty-stale-history"
  | "pick-unknown-permission"
  | "pick-unknown-and-confirmed"
  | "pick-reread-unknown"
  | "pick-queued"
  | "pick-many-checks"
  | "pick-invalidated-last-queue"
  | "pick-expired-landing"
  | "pick-history"
  | "pick-no-prs"
  | "pick-duplicate"
  | "pick-pending-landing"
  | "pick-pending-landing-forged-open"
  | "pick-pending-landing-forged-sha"
  | "finish-read"
  | "finish-merge"
  | "finish-merge-ci-limit"
  | "finish-merge-confirmed-ci-limit"
  | "finish-again-read"
  | "finish-again-dispatch"
  | "finish-comment-zero"
  | "finish-tree-zero"
  | "finish-stacked"
  | "finish-stacked-refused"
  | "finish-unmatched-comment-again-read"
  | "finish-success";

const hasQueuedComment = (mode: Scenario, index: number): boolean =>
  mode === "pick-queued" ||
  mode === "pick-many-checks" ||
  mode === "pick-history" ||
  (mode === "pick-unknown-and-confirmed" && index === 1) ||
  (mode === "pick-reread-unknown" && index === 0) ||
  (mode === "pick-expired-landing" && index === 0) ||
  (mode === "pick-unknown-permission" && index === 0) ||
  (mode === "pick-invalidated-last-queue" && index === 0);

const pullResponse = (mode: Scenario, now: string, pageNumber = 0): string => {
  const hasNextPage = mode === "pick-paginated" && pageNumber < 3;
  const cursors = ["Y3Vyc29yLTE=", "Y3Vyc29yLTI=", "Y3Vyc29yLTM="];
  const start = pageNumber * 10;
  const count = pageNumber === 0 && mode !== "pick-many-checks" ? 10 : 1;
  const updatedAt =
    mode === "pick-paginated" && pageNumber >= 2 ? "2026-12-01T00:00:00Z" : now;
  const contexts =
    mode === "pick-many-checks"
      ? Array.from({ length: 100 }, (_, index) => ({
          __typename: "CheckRun",
          completedAt: now,
          conclusion: "SUCCESS",
          name: `context-${index + 1}`,
          startedAt: now,
          status: "COMPLETED",
        }))
      : [];
  return JSON.stringify({
    data: {
      repository: {
        pullRequests: {
          pageInfo: {
            endCursor: hasNextPage ? (cursors[pageNumber] ?? null) : null,
            hasNextPage,
          },
          nodes: Array.from({ length: count }, (_, index) => ({
            __typename: "PullRequest",
            baseRefName: "main",
            comments: {
              nodes: hasQueuedComment(mode, index)
                ? [
                    {
                      author: { login: "owner" },
                      authorAssociation: "OWNER",
                      body: `Queued to land at ${HEAD}.`,
                      createdAt:
                        mode === "pick-expired-landing"
                          ? new Date(
                              Date.parse(now) - 12 * 3600 * 1000
                            ).toISOString()
                          : now,
                      databaseId: start + index + 1,
                      updatedAt:
                        mode === "pick-expired-landing"
                          ? new Date(
                              Date.parse(now) - 12 * 3600 * 1000
                            ).toISOString()
                          : now,
                    },
                  ]
                : [],
              pageInfo: {
                hasPreviousPage:
                  mode === "pick-unknown-and-confirmed" && index === 0,
              },
            },
            headRefOid: HEAD,
            isDraft: false,
            number: start + index + 1,
            state: "OPEN",
            statusCheckRollup: {
              contexts: {
                nodes: contexts,
                pageInfo: { hasNextPage: mode === "pick-many-checks" },
              },
            },
            updatedAt,
          })),
        },
      },
    },
  });
};

const eventFor = (mode: Scenario): string => {
  if (mode === "pick-no-prs") {
    return JSON.stringify({ workflow_run: { pull_requests: [] } });
  }
  if (mode === "pick-duplicate") {
    return JSON.stringify({ workflow_run: { id: 9001, run_attempt: 2 } });
  }
  return "{}";
};

const runsFor = (mode: Scenario, runs: string, pendingRun: string): string => {
  if (
    mode === "pick-history" ||
    mode === "pick-empty-history" ||
    mode === "pick-empty-stale-history"
  ) {
    return runs;
  }
  return mode.startsWith("pick-pending-landing") ||
    mode === "pick-invalidated-last-queue" ||
    mode === "pick-expired-landing"
    ? pendingRun
    : "";
};

const checkRunsFor = (
  mode: Scenario,
  pendingCheckRun: string,
  checkRuns: string
): string =>
  mode.startsWith("pick-pending-landing") ||
  mode === "pick-invalidated-last-queue" ||
  mode === "pick-expired-landing"
    ? pendingCheckRun
    : checkRuns;

const commitCheckRunsFor = (
  mode: Scenario,
  now: string,
  manyChecks: string
): string => {
  if (mode === "pick-many-checks") {
    return manyChecks;
  }
  if (mode === "pick-unknown-and-confirmed") {
    return JSON.stringify({
      completedAt: now,
      conclusion: "success",
      name: "CI",
      startedAt: now,
      status: "completed",
    });
  }
  return "";
};

const landingStateFor = (mode: Scenario): string =>
  mode === "pick-pending-landing-forged-open" ? "OPEN" : "MERGED";

const landingShaFor = (mode: Scenario): string =>
  mode === "pick-pending-landing-forged-sha"
    ? "f".repeat(40)
    : PENDING_LANDING.sha;

const workflowEventNameFor = (mode: Scenario): string =>
  mode === "pick-no-prs" || mode === "pick-duplicate"
    ? "workflow_run"
    : "schedule";

const runLander = async (
  step: "pick" | "finish",
  mode: Scenario,
  remaining = "4999"
): Promise<LandRunFixture> => {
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
  const now = new Date().toISOString();
  const oldRunTime = new Date(Date.now() - 8 * 3600 * 1000).toISOString();
  const commentTime =
    mode === "pick-expired-landing"
      ? new Date(Date.now() - 12 * 3600 * 1000).toISOString()
      : now;
  const pendingRunTime = mode === "pick-expired-landing" ? oldRunTime : now;
  const preQueueRunTime = new Date(
    Date.parse(commentTime) - 3600 * 1000
  ).toISOString();
  const historyRunTime = mode === "pick-empty-stale-history" ? oldRunTime : now;
  const runs = Array.from({ length: 30 }, (_, index) =>
    JSON.stringify({
      checkSuiteId: 4000 + index,
      conclusion: mode === "pick-history" ? "failure" : "cancelled",
      createdAt: historyRunTime,
      event: "workflow_run",
      headBranch: "main",
      headRepository: "owner/repo",
      id: 3000 - index,
      path: ".github/workflows/land.yml",
      repository: "owner/repo",
      runStartedAt: historyRunTime,
      updatedAt: historyRunTime,
    })
  ).join("\n");
  const pendingRun = JSON.stringify({
    checkSuiteId: 770,
    conclusion: "failure",
    createdAt: pendingRunTime,
    event: "schedule",
    headBranch: "main",
    headRepository: "owner/repo",
    id: 76,
    path: ".github/workflows/land.yml",
    repository: "owner/repo",
    runStartedAt: pendingRunTime,
    updatedAt: pendingRunTime,
  });
  const pendingCheckRun = JSON.stringify({
    id: 780,
    name: "finish",
    status: "completed",
    conclusion: "failure",
    startedAt: pendingRunTime,
    completedAt: pendingRunTime,
    annotationsCount: [
      "pick-invalidated-last-queue",
      "pick-expired-landing",
    ].includes(mode)
      ? 2
      : 1,
  });
  const checkRuns = [
    JSON.stringify({
      id: 1,
      name: "pick",
      status: "completed",
      conclusion: "cancelled",
      startedAt: now,
      completedAt: now,
      annotationsCount: 0,
    }),
    JSON.stringify({
      id: 2,
      name: "finish",
      status: "completed",
      conclusion: "cancelled",
      startedAt: now,
      completedAt: now,
      annotationsCount: 0,
    }),
  ].join("\n");
  const pulls = pullResponse(mode, now);
  const graphQLChecks = Array.from({ length: 100 }, (_, index) => ({
    completedAt: now,
    conclusion: "SUCCESS",
    name: `context-${index + 1}`,
    startedAt: now,
    status: "COMPLETED",
  }));
  const commitCheckRuns = Array.from({ length: 101 }, (_, index) =>
    JSON.stringify({
      completedAt: now,
      conclusion: index === 100 ? "failure" : "success",
      name: `context-${index + 1}`,
      startedAt: now,
      status: "completed",
    })
  ).join("\n");
  writeFileSync(eventPath, eventFor(mode));
  const fakeRuns = runsFor(mode, runs, pendingRun);
  writeFileSync(output, "");
  writeFileSync(summary, "");
  writeFileSync(ghLog, "");
  writeFileSync(gitLog, "");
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
    PATH: bin + path.delimiter + (process.env.PATH ?? ""),
    FAKE_BASE: BASE,
    FAKE_COMMENT_TIME: commentTime,
    FAKE_RUN_CREATED_AT: pendingRunTime,
    FAKE_PRE_QUEUE_RUN_CREATED_AT: preQueueRunTime,
    FAKE_GH_LOG: ghLog,
    FAKE_GH_MODE: mode,
    FAKE_LANDING_NOTE: PENDING_LANDING_NOTE,
    FAKE_LANDING_STATE: landingStateFor(mode),
    FAKE_LANDING_MERGE_SHA: landingShaFor(mode),
    FAKE_VERDICT_NOTE: `#1 at ${HEAD}: an earlier run ended this queue entry`,
    FAKE_GIT_LOG: gitLog,
    FAKE_RUNS: fakeRuns,
    FAKE_CHECK_RUNS: checkRunsFor(mode, pendingCheckRun, checkRuns),
    FAKE_COMMIT_CHECK_RUNS: commitCheckRunsFor(mode, now, commitCheckRuns),
    FAKE_PULLS: pulls,
    FAKE_PULLS_NEXT: pullResponse(mode, now, 1),
    FAKE_PULLS_LAST: pullResponse(mode, now, 2),
    FAKE_PULLS_EXTRA: pullResponse(mode, now, 3),
    FAKE_HEAD: HEAD,
    FAKE_PULL_CHECKS:
      mode === "pick-many-checks" ? JSON.stringify(graphQLChecks) : "[]",
    FAKE_MERGE_SHA: MERGE_SHA,
    FAKE_MERGE_TREE: MERGE_TREE,
    FAKE_JOBS: jobs.map((job) => JSON.stringify(job)).join("\n"),
    FAKE_RESET_AT: String(RESET_AT),
    FAKE_REMAINING: remaining,
    GITHUB_OUTPUT: output,
    GITHUB_EVENT_NAME: workflowEventNameFor(mode),
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_SHA: "",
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
          rebased: MERGE_SHA,
          tree: MERGE_TREE,
        },
      ],
    }),
  };

  const child = spawn(process.execPath, ["scripts/lander.ts", step], {
    cwd: process.cwd(),
    env: environment,
    timeout: 15_000,
  });
  let stdout = "";
  let stderr = "";
  let processError: string | undefined;
  child.stdout?.setEncoding("utf-8");
  child.stdout?.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.setEncoding("utf-8");
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.on("error", (error) => {
    processError = error.message;
  });
  await once(child, "close");
  const status = child.exitCode;
  const signal = child.signalCode;
  if (processError !== undefined) {
    stderr += (stderr.length > 0 ? "\n" : "") + processError;
  } else if (status === null) {
    stderr += `${
      stderr.length > 0 ? "\n" : ""
    }child process closed without an exit code (${signal ?? "unknown signal"})`;
  }

  return { directory, run: { status, stderr, stdout } };
};

interface ScenarioSetup {
  readonly mode: Scenario;
  readonly name: Scenario;
  readonly remaining?: string;
  readonly step: "pick" | "finish";
}

const cleanup = (directory: string): void => {
  rmSync(directory, { force: true, recursive: true });
};

const scenarios = new Map<Scenario, LandRunFixture>();

const scenarioSetups: readonly ScenarioSetup[] = [
  { name: "pick", step: "pick", mode: "pick" },
  { name: "pick-zero", step: "pick", mode: "pick-zero", remaining: "0" },
  { name: "pick-batch", step: "pick", mode: "pick-batch" },
  { name: "pick-paginated", step: "pick", mode: "pick-paginated" },
  { name: "pick-empty-history", step: "pick", mode: "pick-empty-history" },
  {
    name: "pick-empty-stale-history",
    step: "pick",
    mode: "pick-empty-stale-history",
  },
  {
    name: "pick-unknown-permission",
    step: "pick",
    mode: "pick-unknown-permission",
  },
  {
    name: "pick-unknown-and-confirmed",
    step: "pick",
    mode: "pick-unknown-and-confirmed",
  },
  {
    name: "pick-reread-unknown",
    step: "pick",
    mode: "pick-reread-unknown",
  },
  { name: "pick-queued", step: "pick", mode: "pick-queued" },
  { name: "pick-many-checks", step: "pick", mode: "pick-many-checks" },
  {
    name: "pick-invalidated-last-queue",
    step: "pick",
    mode: "pick-invalidated-last-queue",
  },
  {
    name: "pick-expired-landing",
    step: "pick",
    mode: "pick-expired-landing",
  },
  { name: "pick-history", step: "pick", mode: "pick-history" },
  { name: "pick-no-prs", step: "pick", mode: "pick-no-prs" },
  { name: "pick-duplicate", step: "pick", mode: "pick-duplicate" },
  {
    name: "pick-pending-landing",
    step: "pick",
    mode: "pick-pending-landing",
  },
  {
    name: "pick-pending-landing-forged-open",
    step: "pick",
    mode: "pick-pending-landing-forged-open",
  },
  {
    name: "pick-pending-landing-forged-sha",
    step: "pick",
    mode: "pick-pending-landing-forged-sha",
  },
  { name: "finish-read", step: "finish", mode: "finish-read" },
  { name: "finish-merge", step: "finish", mode: "finish-merge" },
  {
    name: "finish-merge-ci-limit",
    step: "finish",
    mode: "finish-merge-ci-limit",
  },
  {
    name: "finish-merge-confirmed-ci-limit",
    step: "finish",
    mode: "finish-merge-confirmed-ci-limit",
  },
  { name: "finish-again-read", step: "finish", mode: "finish-again-read" },
  {
    name: "finish-again-dispatch",
    step: "finish",
    mode: "finish-again-dispatch",
  },
  {
    name: "finish-unmatched-comment-again-read",
    step: "finish",
    mode: "finish-unmatched-comment-again-read",
  },
  {
    name: "finish-comment-zero",
    step: "finish",
    mode: "finish-comment-zero",
  },
  { name: "finish-success", step: "finish", mode: "finish-success" },
  { name: "finish-tree-zero", step: "finish", mode: "finish-tree-zero" },
];

const stackSetups: readonly ScenarioSetup[] = [
  { name: "finish-stacked", step: "finish", mode: "finish-stacked" },
  {
    name: "finish-stacked-refused",
    step: "finish",
    mode: "finish-stacked-refused",
  },
];

const setupBatch = async (
  offset: number,
  setups = scenarioSetups
): Promise<void> => {
  const batch = setups.slice(offset, offset + 3);
  if (batch.length === 0) {
    return;
  }

  await Promise.all(
    batch.map(async (setup) => {
      const fixture = await runLander(setup.step, setup.mode, setup.remaining);
      scenarios.set(setup.name, fixture);
    })
  );
  await setupBatch(offset + batch.length, setups);
};

beforeAll(async () => {
  await setupBatch(0);
}, 30_000);

// Apart from the rest, so the hook above keeps its time.
beforeAll(async () => {
  await setupBatch(0, stackSetups);
});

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

const assertRestTerms = (
  output: string,
  expected: Readonly<Record<string, number>>
): void => {
  const line = output
    .split("\n")
    .find((each) => each.startsWith("lander requests step=pick "));
  assert.ok(line !== undefined, "pick request counts are reported");
  const totalText =
    /\brest_calls=(?<count>\d+)/u.exec(line)?.groups?.count ?? "";
  assert.ok(totalText !== "", "the total REST count is present");
  const total = Number(totalText);
  const actual = Object.fromEntries(
    [
      ...line.matchAll(
        /\b(?<term>2N|W6?|M6?|S6?|P|A6?|N|K|C|U|V|L6?|D|E|other)=(?<count>\d+(?:\.\d+)?)/gu
      ),
    ].map((match) => [match.groups?.term ?? "", Number(match.groups?.count)])
  );
  assert.deepEqual(actual, expected);
  assert.equal(
    Object.entries(actual).reduce(
      (sum, [term, count]) => sum + (term === "N" ? 0 : count),
      0
    ),
    total
  );
};

const parseArguments = (line: string): string[] => {
  const parsed: unknown = JSON.parse(line);
  if (
    !Array.isArray(parsed) ||
    !parsed.every((value): value is string => typeof value === "string")
  ) {
    throw new Error("the fake gh log entry is an array of arguments");
  }
  return parsed;
};

test("pick exits before GitHub when a completed workflow has no pull requests", () => {
  const { directory, run } = scenario("pick-no-prs");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /queue is unchanged/u);
  assert.equal(readFileSync(path.join(directory, "gh-log"), "utf-8"), "");
  assert.equal(readFileSync(path.join(directory, "git-log"), "utf-8"), "");
});

test("pick reads labelled pull requests and comments in one GraphQL call", () => {
  const { directory, run } = scenario("pick-batch");
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stdout,
    /Nothing is queued/u,
    readFileSync(path.join(directory, "gh-log"), "utf-8")
  );
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8")
    .trim()
    .split("\n")
    .map(parseArguments);
  assert.equal(calls.length, 2);
  const [query] = calls;
  assert.ok(query !== undefined);
  assert.ok(query.includes("graphql"));
  assert.ok(!query.includes("--paginate"));
  assert.ok(!query.includes("--slurp"));
  assert.match(query.join(" "), /labels: \["land"\]/u);
  assert.match(query.join(" "), /repository\(owner: "owner", name: "repo"\)/u);
  assert.match(query.join(" "), /states: OPEN/u);
  assert.match(query.join(" "), /direction: DESC/u);
  assert.match(
    query.join(" "),
    /comments\(last: 100, orderBy: \{ field: UPDATED_AT, direction: ASC \}/u
  );
  assert.match(query.join(" "), /statusCheckRollup/u);
  assert.doesNotMatch(
    query.join(" "),
    /issues\/\d+\/comments|issues\?labels=/u
  );
  assert.equal(
    calls.some((args) =>
      args.some((argument) =>
        argument.includes("actions/workflows/land.yml/runs?")
      )
    ),
    true
  );
  assert.match(
    run.stdout,
    /lander requests step=pick rest_calls=1 graphql_calls=1 git_fetch=0 git_push=1/u
  );
  assert.match(
    readFileSync(path.join(directory, "summary"), "utf-8"),
    /lander requests step=pick rest_calls=1 graphql_calls=1 git_fetch=0 git_push=1/u
  );
});

test("pick follows GraphQL cursors and stops when the old-window boundary is reached", () => {
  const { directory, run } = scenario("pick-paginated");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Nothing is queued/u);
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8")
    .trim()
    .split("\n")
    .map(parseArguments);
  const graphql = calls.filter((args) => args.includes("graphql"));
  assert.equal(graphql.length, 3);
  assert.equal(graphql[1]?.includes("endCursor=Y3Vyc29yLTE="), true);
  assert.equal(graphql[2]?.includes("endCursor=Y3Vyc29yLTI="), true);
  assert.equal(calls.length, 4);
});

test("an unapproved queue scans recent runs once to retry deferred landing comments", () => {
  const { directory, run } = scenario("pick-empty-history");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Nothing is queued/u);
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8")
    .trim()
    .split("\n")
    .map(parseArguments);
  assert.equal(calls.length, 32);
  assert.equal(calls.filter((args) => args.includes("graphql")).length, 1);
  assert.equal(
    calls.filter((args) =>
      args.some((argument) =>
        argument.includes("actions/workflows/land.yml/runs?")
      )
    ).length,
    1
  );
  assert.equal(
    calls.filter((args) =>
      args.some((argument) => argument.includes("check-suites/"))
    ).length,
    30
  );
  assert.equal(
    calls.filter((args) =>
      args.some((argument) => argument.includes("/annotations?"))
    ).length,
    0
  );
});

test("an empty pick limits its REST reads to the landing retry window", () => {
  const { directory, run } = scenario("pick-empty-stale-history");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Nothing is queued/u);
  assert.match(
    run.stdout,
    /lander landing retry cutoff=.* older notes=not retried/u
  );
  assert.match(
    run.stdout,
    /lander requests step=pick rest_calls=1 graphql_calls=1 git_fetch=0 git_push=1/u
  );
  const expectedTerms = {
    W: 0,
    W6: 1,
    M: 0,
    M6: 0,
    S: 0,
    S6: 0,
    P: 0,
    A: 0,
    A6: 0,
    N: 0,
    "2N": 0,
    K: 0,
    C: 0,
    U: 0,
    V: 0,
    L: 0,
    L6: 0,
    D: 0,
    E: 0,
    other: 0,
  };
  assertRestTerms(run.stdout, expectedTerms);
  const summary = readFileSync(path.join(directory, "summary"), "utf-8");
  assert.match(
    summary,
    /lander landing retry cutoff=.* older notes=not retried/u
  );
  assert.match(
    summary,
    /lander requests step=pick rest_calls=1 graphql_calls=1 git_fetch=0 git_push=1/u
  );
  assertRestTerms(summary, expectedTerms);
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8")
    .trim()
    .split("\n")
    .map(parseArguments);
  assert.equal(calls.length, 2);
  assert.equal(
    calls.some((args) =>
      args.some((argument) => argument.includes("check-suites/"))
    ),
    false
  );
});

test("an unknown permission cannot supply a candidate queue cutoff", () => {
  const { directory, run } = scenario("pick-unknown-permission");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /No queue entry is confirmed\./u);
  assert.match(
    run.stdout,
    /lander passed over #1 \(queue state unreadable: GitHub did not say who may write to the repository\); the next pick reads it again/u
  );
  assert.match(
    readFileSync(path.join(directory, "summary"), "utf-8"),
    /lander passed over #1 \(queue state unreadable: GitHub did not say who may write to the repository\); the next pick reads it again/u
  );
  assert.match(
    run.stdout,
    /lander requests step=pick rest_calls=2 graphql_calls=1 git_fetch=0 git_push=1/u
  );
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /collaborators\/owner\/permission/u);
  assert.match(calls, /actions\/workflows\/land\.yml\/runs\?/u);
  assert.doesNotMatch(calls, /check-suites\/|\/commits\//u);
});

test("an unreadable queue entry is named and skipped while a confirmed entry proceeds", () => {
  const { directory, run } = scenario("pick-unknown-and-confirmed");
  assert.equal(run.status, 0, run.stderr);
  const passedOver =
    "lander passed over #1 (queue state unreadable: queue comments could not be read); the next pick reads it again";
  assert.ok(run.stdout.includes(passedOver));
  const summary = readFileSync(path.join(directory, "summary"), "utf-8");
  assert.ok(summary.includes(passedOver));
  assert.match(run.stdout, /#2: .*prefix-1/u);
  const ghCalls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.doesNotMatch(ghCalls, /"pr","view","1"/u);
  assert.match(ghCalls, /"pr","view","2"/u);
  const gitCalls = readFileSync(path.join(directory, "git-log"), "utf-8");
  assert.match(gitCalls, /refs\/heads\/land-queue\/train-77-1/u);
});

test("a queue entry unreadable on final reread is not read or staged as a candidate", () => {
  const { directory, run } = scenario("pick-reread-unknown");
  assert.equal(run.status, 0, run.stderr);
  const passedOver =
    "lander passed over #1 (queue state unreadable: queue comments could not be read); the next pick reads it again";
  assert.ok(run.stdout.includes(passedOver));
  const summary = readFileSync(path.join(directory, "summary"), "utf-8");
  assert.ok(summary.includes(passedOver));
  const ghCalls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.doesNotMatch(ghCalls, /"pr","view","1"/u);
  assert.doesNotMatch(ghCalls, /\/commits\//u);
  assert.doesNotMatch(
    readFileSync(path.join(directory, "git-log"), "utf-8"),
    /refs\/heads\/land-queue\/train-77-/u
  );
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
  assert.doesNotMatch(calls.join("\n"), /graphql|\/issues\/|check-suites/u);
});

test("pick retries a landing comment left by an earlier rate-limited finish", () => {
  const { directory, run } = scenario("pick-pending-landing");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Nothing is queued/u);
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /state,mergeCommit/u);
  assert.match(calls, /check-runs\/780\/annotations/u);
  assert.match(calls, /git\/commits\/c{40}/u);
  assert.match(calls, /issues\/7\/comments.*body=Landed as c{40}/u);
});

test("a candidate-window landing note outside the retry bound is reported and not retried", () => {
  const { directory, run } = scenario("pick-expired-landing");
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stdout,
    /lander landing note pull_request=7 sha=c{40} status=not retried/u
  );
  assert.match(run.stdout, /::notice title=Lander landing note not retried::/u);
  const summary = readFileSync(path.join(directory, "summary"), "utf-8");
  assert.match(
    summary,
    /lander landing note pull_request=7 sha=c{40} status=not retried/u
  );
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /check-runs\/780\/annotations/u);
  assert.doesNotMatch(calls, /check-suites\/769\/check-runs/u);
  assert.doesNotMatch(calls, /state,mergeCommit|body=Landed as/u);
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
    /git\/commits\/c{40}|issues\/7\/comments.*body=Landed as/u
  );
});

test("pick skips a landing note whose SHA differs from the merged pull request", () => {
  const { directory, run } = scenario("pick-pending-landing-forged-sha");
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stdout,
    /::notice title=Lander landing replay skipped::#7 merged as f{40}, not the recorded c{40}/u
  );
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /state,mergeCommit/u);
  assert.doesNotMatch(
    calls,
    /git\/commits\/c{40}|issues\/7\/comments.*body=Landed as/u
  );
});

test("pick uses GraphQL for discovery and rechecks queued pull requests before staging", () => {
  const { directory, run } = scenario("pick-queued");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /No queued pull request is ready yet/u);
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8")
    .trim()
    .split("\n")
    .map(parseArguments);
  assert.equal(calls.length, 53);
  const query = calls.find((args) => args.includes("graphql"));
  assert.ok(query !== undefined);
  assert.match(query.join(" "), /labels: \["land"\]/u);
  assert.match(
    query.join(" "),
    /comments\(last: 100, orderBy: \{ field: UPDATED_AT, direction: ASC \}/u
  );
  assert.equal(
    calls.some((args) =>
      args.some((argument) => /issues\/\d+\/comments|pr view/u.test(argument))
    ),
    true
  );
  assert.equal(
    calls.filter((args) =>
      args.some((argument) => /\/issues\/\d+\/comments\?/u.test(argument))
    ).length,
    10
  );
  assert.equal(
    calls.filter((args) => args[0] === "pr" && args.includes("view")).length,
    10
  );
  assert.equal(
    calls.filter((args) =>
      args.some((argument) =>
        argument.includes(`/commits/${HEAD}/check-runs?filter=all`)
      )
    ).length,
    10
  );
  assert.equal(
    calls.filter((args) =>
      args.some((argument) => argument.includes("/statuses?per_page=100"))
    ).length,
    10
  );
});

test("pick reads a failing check beyond GraphQL's first 100 contexts before staging", () => {
  const { directory, run } = scenario("pick-many-checks");
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stdout,
    /checks that did not pass on its head: `context-101`/u
  );
  assert.doesNotMatch(run.stdout, /Train onto main/u);
  assert.equal(readFileSync(path.join(directory, "git-log"), "utf-8"), "");

  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8")
    .trim()
    .split("\n")
    .map(parseArguments);
  const checkReads = calls.filter((args) =>
    args.some((argument) => argument.includes(`/commits/${HEAD}/check-runs?`))
  );
  const statusReads = calls.filter((args) =>
    args.some((argument) => argument.includes(`/commits/${HEAD}/statuses?`))
  );
  assert.equal(checkReads.length, 4);
  assert.equal(statusReads.length, 2);
  assert.deepEqual(
    checkReads.map((args) =>
      args.find((argument) => argument.includes(`/commits/${HEAD}/check-runs?`))
    ),
    [
      `repos/owner/repo/commits/${HEAD}/check-runs?filter=all&per_page=100&page=1`,
      `repos/owner/repo/commits/${HEAD}/check-runs?filter=all&per_page=100&page=2`,
      `repos/owner/repo/commits/${HEAD}/check-runs?filter=all&per_page=100&page=1`,
      `repos/owner/repo/commits/${HEAD}/check-runs?filter=all&per_page=100&page=2`,
    ]
  );
  assert.ok(
    statusReads.every((args) =>
      args.some((argument) =>
        argument.includes("/statuses?per_page=100&page=1")
      )
    )
  );
});

test("pick retries pending landing notes when earlier annotations cancel its last queue entry", () => {
  const { directory, run } = scenario("pick-invalidated-last-queue");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Nothing is queued\./u);

  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8")
    .trim()
    .split("\n")
    .map(parseArguments);
  assert.equal(
    calls.some(
      (args) =>
        args.includes("-f") &&
        args.some((argument) => argument.includes("/issues/7/comments")) &&
        args.some((argument) => argument.startsWith("body=Landed as "))
    ),
    true
  );
});

test("a ten pull request pick with thirty failed runs counts candidate reads and annotation pages", () => {
  const { directory, run } = scenario("pick-history");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /No queued pull request is ready yet/u);
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8")
    .trim()
    .split("\n")
    .map(parseArguments);
  assert.equal(calls.length, 85);
  assert.equal(calls.filter((args) => args.includes("graphql")).length, 1);
  assert.equal(
    calls.filter((args) => args.some((arg) => arg.includes("check-suites/")))
      .length,
    30
  );
  assert.equal(
    calls.filter((args) =>
      args.some((arg) => arg.includes("/annotations?per_page=100&page="))
    ).length,
    2
  );
  const candidates = 10;
  const failedRuns = 30;
  const annotationPages = 2;
  const initialPermissionReads = 1;
  const expectedRestCalls =
    1 + initialPermissionReads + 4 * candidates + failedRuns + annotationPages;
  assert.match(
    run.stdout,
    new RegExp(
      `lander requests step=pick rest_calls=${expectedRestCalls} graphql_calls=11 git_fetch=1 git_push=1`,
      "u"
    )
  );
  const expectedTerms = {
    W: 1,
    W6: 0,
    M: 30,
    M6: 0,
    S: 0,
    S6: 0,
    P: 0,
    A: 2,
    A6: 0,
    N: 10,
    "2N": 20,
    K: 0,
    C: 10,
    U: 1,
    V: 10,
    L: 0,
    L6: 0,
    D: 0,
    E: 0,
    other: 0,
  };
  assertRestTerms(run.stdout, expectedTerms);
  assertRestTerms(
    readFileSync(path.join(directory, "summary"), "utf-8"),
    expectedTerms
  );
  assert.equal(
    calls.filter((args) =>
      args.some((argument) =>
        argument.includes(`/commits/${HEAD}/check-runs?filter=all`)
      )
    ).length,
    10
  );
  assert.equal(
    calls.filter((args) =>
      args.some((argument) => argument.includes("/statuses?per_page=100"))
    ).length,
    10
  );
});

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

test("a confirmed merge with a rate-limited CI dispatch writes no README", () => {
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
    /::error title=Lander unsaid landing::#7 merged as c{40}/u
  );
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.match(calls, /pulls\/7\/merge/u);
  assert.match(calls, /state,mergeCommit/u);
  assert.match(calls, /actions\/workflows\/ci.yml\/dispatches/u);
  const summary = readFileSync(path.join(directory, "summary"), "utf-8");
  assert.match(summary, /#7 merged as c{40}/u);
  assert.match(summary, /CI on main was not dispatched/u);
  assert.match(summary, /gh workflow run ci.yml --ref main/u);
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

test("a one pull request finish measures its complete API path", () => {
  const { directory, run } = scenario("finish-success");
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    readFileSync(path.join(directory, "output"), "utf-8"),
    /landed=true/u
  );
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8")
    .trim()
    .split("\n")
    .map(parseArguments);
  assert.equal(calls.length, 11);
  assert.equal(
    calls.some((args) =>
      args.some((argument) => argument.includes("pulls/7/merge"))
    ),
    true
  );
  assert.equal(
    calls.some((args) =>
      args.some((argument) => argument.includes("issues?labels=land"))
    ),
    true
  );
});

test("finish dissolves a stack made since the pick, merges the proved head, and gives what was above main", () => {
  const { directory, run } = scenario("finish-stacked");
  assert.equal(run.status, 0, run.stderr);
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8")
    .trim()
    .split("\n")
    .map((line) => parseArguments(line).join(" "));
  const at = (part: string): number =>
    calls.findIndex((call) => call.includes(part));
  assert.ok(at("stacks/5/unstack") !== -1);
  // Main's tip is read after the dissolve, right before the merge: nothing slow in between.
  assert.ok(at("stacks/5/unstack") < at("git/ref/heads/main"));
  assert.ok(at("git/ref/heads/main") < at("pulls/7/merge"));
  assert.ok((calls[at("pulls/7/merge")] ?? "").includes(`sha=${HEAD}`));
  assert.ok(at("issues/7/comments -f body=Landed as") !== -1);
  assert.ok(at("PATCH repos/owner/repo/pulls/8 -f base=main") !== -1);
  assert.ok(
    (calls[at("issues/8/comments")] ?? "").includes(
      `git rebase --onto origin/main ${HEAD}`
    )
  );
  assert.ok(at(`/compare/${HEAD}...${BASE}?`) !== -1);
  assert.ok(
    at("issues/8/comments") < at("PATCH repos/owner/repo/pulls/8 -f base=main")
  );
  assert.ok(at("pulls/8 -f base=main") < at("issues?labels=land"));
});

test("finish merges nothing when GitHub will not dissolve a stack made since the pick", () => {
  const { directory } = scenario("finish-stacked-refused");
  const calls = readFileSync(path.join(directory, "gh-log"), "utf-8");
  assert.ok(calls.includes("stacks/5/unstack"));
  assert.ok(calls.includes(`Not landed at ${HEAD}: it is in a stack`));
  assert.ok(!calls.includes("pulls/7/merge"));
});
