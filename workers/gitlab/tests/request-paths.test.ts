// Where each function whose path is a template sends its requests, as connect fills the template:
// the exact method, path and query, through connect's stand-in. A project's or group's full path
// is one segment with its slashes as %2F, as are a branch, tag, commit, variable key and a file's
// path in the files API; a path inside a job's artifacts keeps its slashes, each part encoded.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { wentTo } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  api,
  apiGet,
  approveMr,
  cancelJob,
  cancelPipeline,
  closeIssue,
  commentIssue,
  commentMr,
  commitFiles,
  compareRefs,
  createBranch,
  createIssue,
  createMr,
  createUpload,
  deleteBranch,
  deleteVariable,
  diffMr,
  listMrCommits,
  doneTodo,
  downloadArtifacts,
  downloadRepo,
  editIssue,
  editMr,
  jobArtifact,
  jobLog,
  listBranches,
  listCommits,
  listEvents,
  listIssueNotes,
  listIssues,
  listMrDiscussions,
  listMrs,
  listPipelines,
  listReleases,
  listRepos,
  listTree,
  listVariables,
  mergeMr,
  playJob,
  readFile,
  replyMr,
  retryJob,
  retryPipeline,
  runPipeline,
  searchCode,
  searchCommits,
  searchIssues,
  searchMrs,
  searchRepos,
  setVariable,
  viewCommit,
  viewIssue,
  viewJob,
  viewMr,
  viewPipeline,
  viewRelease,
  viewRepo,
} from "../src/contracts.ts";
import {
  discussion,
  gitlab,
  mergeRequest,
  ok,
  pipeline,
  project,
} from "./fixtures.ts";

// The project's pattern allows letters, digits, _ . - and /; a full path with all of them.
const PROJECT = "team.x/sub-group/my_project";
const P = "/api/v4/projects/team.x%2Fsub-group%2Fmy_project";
const GROUP = "team.x/sub-group";
const G = "/api/v4/groups/team.x%2Fsub-group";
// A branch, tag or commit may hold any character but control characters and ..
const BRANCH = "fix/Q3 plan+a@b";
const BRANCH_SEGMENT = "fix%2FQ3%20plan%2Ba%40b";
const FILE = "docs/Q3 plan+a@.md";

const empty = ok([]);
const commit = { author_name: "Ada", id: "c2", short_id: "c2", title: "Fix" };
const variable = {
  environment_scope: "*",
  key: "RELEASE_2",
  masked: false,
  protected: false,
  value: "1.2",
  variable_type: "env_var",
};
const file = {
  blob_id: "b1",
  content: "aGk=",
  file_path: FILE,
  last_commit_id: "c2",
  ref: "main",
  size: 2,
};

const cases: readonly (readonly [
  string,
  ReturnType<typeof call>,
  readonly string[],
  (Answer | ((sent: Sent) => Answer))?,
])[] = [
  // Repositories.
  ["viewing a project", call(viewRepo, { project: PROJECT }), [`GET ${P}`]],
  [
    "listing a group's projects",
    call(listRepos, { group: GROUP, page: 2, per_page: 5 }),
    [
      `GET ${G}/projects?include_subgroups=true&order_by=last_activity_at&page=2&per_page=5`,
    ],
    empty,
  ],
  [
    "listing a folder of the tree",
    call(listTree, { path: FILE, project: PROJECT, ref: BRANCH }),
    [
      `GET ${P}/repository/tree?path=docs%2FQ3+plan%2Ba%40.md&per_page=20&ref=fix%2FQ3+plan%2Ba%40b`,
    ],
    empty,
  ],
  [
    "reading a file at a ref",
    call(readFile, { path: FILE, project: PROJECT, ref: BRANCH }),
    [
      `GET ${P}/repository/files/docs%2FQ3%20plan%2Ba%40.md?ref=fix%2FQ3+plan%2Ba%40b`,
    ],
    ok(file),
  ],
  [
    "reading a file at the default branch",
    call(readFile, { path: "a b.ts", project: "42" }),
    [
      "GET /api/v4/projects/42",
      "GET /api/v4/projects/42/repository/files/a%20b.ts?ref=main",
    ],
    (sent: Sent) =>
      sent.path === "/api/v4/projects/42" ? ok(project) : ok(file),
  ],
  [
    "comparing refs",
    call(compareRefs, { from: "v1.0", project: PROJECT, to: BRANCH }),
    [`GET ${P}/repository/compare?from=v1.0&to=fix%2FQ3+plan%2Ba%40b`],
    ok({ commits: [], diffs: [] }),
  ],
  [
    "listing branches",
    call(listBranches, { project: PROJECT, search: "Q3 plan" }),
    [`GET ${P}/repository/branches?per_page=20&search=Q3+plan`],
    empty,
  ],
  [
    "listing commits",
    call(listCommits, { author: "a.b+c@example.com", project: PROJECT }),
    [`GET ${P}/repository/commits?author=a.b%2Bc%40example.com&per_page=20`],
    empty,
  ],
  [
    "viewing a commit and its diff",
    call(viewCommit, { project: PROJECT, sha: BRANCH }),
    [
      `GET ${P}/repository/commits/${BRANCH_SEGMENT}`,
      `GET ${P}/repository/commits/${BRANCH_SEGMENT}/diff?page=1&per_page=100`,
    ],
    (sent: Sent) => (sent.path.endsWith("/diff") ? empty : ok(commit)),
  ],
  // Merge requests and reviews.
  [
    "listing a project's merge requests",
    call(listMrs, { project: PROJECT }),
    [`GET ${P}/merge_requests?per_page=20&state=opened`],
    empty,
  ],
  [
    "listing a group's merge requests",
    call(listMrs, { group: GROUP }),
    [`GET ${G}/merge_requests?per_page=20&state=opened`],
    empty,
  ],
  [
    "listing the account's merge requests",
    call(listMrs, {}),
    [
      "GET /api/v4/merge_requests?per_page=20&scope=assigned_to_me&state=opened",
    ],
    empty,
  ],
  [
    "viewing a merge request and its approvals",
    call(viewMr, { iid: 12, project: PROJECT }),
    [`GET ${P}/merge_requests/12`, `GET ${P}/merge_requests/12/approvals`],
    (sent: Sent) =>
      sent.path.endsWith("/approvals")
        ? ok({ approved_by: [] })
        : ok(mergeRequest),
  ],
  [
    "reading a merge request's diff",
    call(diffMr, { iid: 12, project: PROJECT }),
    [`GET ${P}/merge_requests/12/diffs?per_page=20`],
    empty,
  ],
  [
    "reading a merge request's commits",
    call(listMrCommits, { iid: 12, project: PROJECT }),
    [`GET ${P}/merge_requests/12/commits?per_page=20`],
    empty,
  ],
  [
    "opening a merge request into the default branch",
    call(createMr, { project: PROJECT, source_branch: BRANCH, title: "Fix" }),
    [`GET ${P}`, `POST ${P}/merge_requests`],
    (sent: Sent) => (sent.method === "GET" ? ok(project) : ok(mergeRequest)),
  ],
  [
    "editing a merge request",
    call(editMr, { iid: 12, project: PROJECT, title: "Q3 plan/draft" }),
    [`PUT ${P}/merge_requests/12`],
    ok(mergeRequest),
  ],
  [
    "merging a merge request",
    call(mergeMr, { iid: 12, project: PROJECT }),
    [`PUT ${P}/merge_requests/12/merge`],
    ok(mergeRequest),
  ],
  [
    "listing a merge request's threads",
    call(listMrDiscussions, { iid: 12, project: PROJECT }),
    [`GET ${P}/merge_requests/12/discussions?per_page=20`],
    empty,
  ],
  [
    "approving a merge request",
    call(approveMr, { iid: 12, project: PROJECT, sha: "abc123" }),
    [`POST ${P}/merge_requests/12/approve`],
    ok({}),
  ],
  [
    "taking back an approval",
    call(approveMr, { iid: 12, project: PROJECT, revoke: true }),
    [`POST ${P}/merge_requests/12/unapprove`],
    ok({}),
  ],
  [
    "commenting on a line of a merge request",
    call(commentMr, {
      body: "Why?",
      iid: 12,
      line: 3,
      path: FILE,
      project: PROJECT,
    }),
    [`GET ${P}/merge_requests/12`, `POST ${P}/merge_requests/12/discussions`],
    (sent: Sent) =>
      sent.method === "GET"
        ? ok({ diff_refs: { base_sha: "a", head_sha: "b", start_sha: "c" } })
        : ok(discussion),
  ],
  [
    "replying to a thread and resolving it",
    call(replyMr, {
      body: "Done.",
      discussion_id: "6a9c17",
      iid: 12,
      project: PROJECT,
      resolve: true,
    }),
    [
      `POST ${P}/merge_requests/12/discussions/6a9c17/notes`,
      `PUT ${P}/merge_requests/12/discussions/6a9c17`,
    ],
    ok(discussion),
  ],
  [
    "replying to a thread",
    call(replyMr, {
      body: "Done.",
      discussion_id: "6a9c17",
      iid: 12,
      project: PROJECT,
    }),
    [
      `POST ${P}/merge_requests/12/discussions/6a9c17/notes`,
      `GET ${P}/merge_requests/12/discussions/6a9c17`,
    ],
    ok(discussion),
  ],
  // Issues.
  [
    "listing a project's issues",
    call(listIssues, { project: PROJECT }),
    [`GET ${P}/issues?per_page=20&state=opened`],
    empty,
  ],
  [
    "listing a group's issues",
    call(listIssues, { group: GROUP }),
    [`GET ${G}/issues?per_page=20&state=opened`],
    empty,
  ],
  [
    "listing the account's issues",
    call(listIssues, {}),
    ["GET /api/v4/issues?per_page=20&scope=assigned_to_me&state=opened"],
    empty,
  ],
  [
    "viewing an issue",
    call(viewIssue, { iid: 7, project: PROJECT }),
    [`GET ${P}/issues/7`],
  ],
  [
    "reading an issue's comments",
    call(listIssueNotes, { iid: 7, project: PROJECT }),
    [`GET ${P}/issues/7/notes?order_by=created_at&per_page=20&sort=asc`],
    empty,
  ],
  [
    "opening an issue",
    call(createIssue, { project: PROJECT, title: "Q3 plan/draft" }),
    [`POST ${P}/issues`],
  ],
  [
    "editing an issue",
    call(editIssue, { iid: 7, project: PROJECT, title: "Q3 plan/draft" }),
    [`PUT ${P}/issues/7`],
  ],
  [
    "closing an issue with a comment",
    call(closeIssue, { comment: "Done.", iid: 7, project: PROJECT }),
    [`POST ${P}/issues/7/notes`, `PUT ${P}/issues/7`],
    (sent: Sent) => ok(sent.method === "POST" ? discussion.notes[0] : {}),
  ],
  [
    "commenting on an issue",
    call(commentIssue, { body: "Done.", iid: 7, project: PROJECT }),
    [`POST ${P}/issues/7/notes`],
  ],
  // Pipelines and jobs.
  [
    "listing a project's pipelines",
    call(listPipelines, { project: PROJECT, ref: BRANCH }),
    [`GET ${P}/pipelines?per_page=20&ref=fix%2FQ3+plan%2Ba%40b`],
    empty,
  ],
  [
    "listing a merge request's pipelines",
    call(listPipelines, { mr: 12, project: PROJECT }),
    [`GET ${P}/merge_requests/12/pipelines?per_page=20`],
    empty,
  ],
  [
    "viewing a pipeline and its jobs",
    call(viewPipeline, { pipeline_id: 900, project: PROJECT }),
    [
      `GET ${P}/pipelines/900`,
      `GET ${P}/pipelines/900/jobs?page=1&per_page=100`,
    ],
    (sent: Sent) => (sent.path.endsWith("/jobs") ? empty : ok(pipeline)),
  ],
  [
    "running a pipeline",
    call(runPipeline, { project: PROJECT, ref: BRANCH }),
    [`POST ${P}/pipeline`],
  ],
  [
    "retrying a pipeline",
    call(retryPipeline, { pipeline_id: 900, project: PROJECT }),
    [`POST ${P}/pipelines/900/retry`],
  ],
  [
    "cancelling a pipeline",
    call(cancelPipeline, { pipeline_id: 900, project: PROJECT }),
    [`POST ${P}/pipelines/900/cancel`],
  ],
  [
    "viewing a job",
    call(viewJob, { job_id: 5001, project: PROJECT }),
    [`GET ${P}/jobs/5001`],
  ],
  [
    "reading a job's log",
    call(jobLog, { job_id: 5001, project: PROJECT }),
    [`GET ${P}/jobs/5001/trace`],
    { body: "ok\n", content_type: "text/plain", status: 200 },
  ],
  [
    "retrying a job",
    call(retryJob, { job_id: 5001, project: PROJECT }),
    [`POST ${P}/jobs/5001/retry`],
  ],
  [
    "cancelling a job",
    call(cancelJob, { job_id: 5001, project: PROJECT }),
    [`POST ${P}/jobs/5001/cancel`],
  ],
  [
    "playing a job",
    call(playJob, { job_id: 5001, project: PROJECT }),
    [`POST ${P}/jobs/5001/play`],
  ],
  [
    "reading a file in a job's artifacts",
    call(jobArtifact, {
      job_id: 5001,
      path: "coverage/Q3 plan+a@b/index.html",
      project: PROJECT,
    }),
    [`GET ${P}/jobs/5001/artifacts/coverage/Q3%20plan%2Ba%40b/index.html`],
  ],
  // Search and releases.
  [
    "searching a project's code",
    call(searchCode, { project: PROJECT, query: "a b/c", ref: BRANCH }),
    [
      `GET ${P}/search?per_page=20&ref=fix%2FQ3+plan%2Ba%40b&scope=blobs&search=a+b%2Fc`,
    ],
    empty,
  ],
  [
    "searching a group's issues",
    call(searchIssues, { group: GROUP, query: "Q3 plan" }),
    [`GET ${G}/search?per_page=20&scope=issues&search=Q3+plan`],
    empty,
  ],
  [
    "searching every merge request",
    call(searchMrs, { query: "Q3 plan" }),
    ["GET /api/v4/search?per_page=20&scope=merge_requests&search=Q3+plan"],
    empty,
  ],
  [
    "searching a group's projects",
    call(searchRepos, { group: GROUP, query: "engine" }),
    [`GET ${G}/search?per_page=20&scope=projects&search=engine`],
    empty,
  ],
  [
    "searching a project's commits",
    call(searchCommits, { project: PROJECT, query: "fix" }),
    [`GET ${P}/search?per_page=20&scope=commits&search=fix`],
    empty,
  ],
  [
    "listing releases",
    call(listReleases, { project: PROJECT }),
    [`GET ${P}/releases?per_page=20`],
    empty,
  ],
  [
    "viewing a release by its tag",
    call(viewRelease, { project: PROJECT, tag: "v1.2/rc 1+b@x" }),
    [`GET ${P}/releases/v1.2%2Frc%201%2Bb%40x`],
  ],
  [
    "reading any REST path, already encoded",
    call(apiGet, {
      path: "/api/v4/projects/team%2Fengine/wikis/Q3%20plan%2Bdraft@x",
    }),
    ["GET /api/v4/projects/team%2Fengine/wikis/Q3%20plan%2Bdraft@x"],
  ],
  [
    "reading a REST path with brackets and a bar, which go out encoded",
    call(apiGet, { path: "/api/v4/projects/42/wikis/a[1]|b" }),
    ["GET /api/v4/projects/42/wikis/a%5B1%5D%7Cb"],
  ],
  [
    "sending a request to a REST path",
    call(api, { method: "DELETE", path: "/api/v4/projects/42/wikis/a%2Fb" }),
    ["DELETE /api/v4/projects/42/wikis/a%2Fb"],
  ],
  [
    "sending a GraphQL query",
    call(api, {
      body: { query: "{ currentUser { username } }" },
      method: "POST",
      path: "/api/graphql",
    }),
    ["POST /api/graphql"],
  ],
  // Files, branches and downloads.
  [
    "uploading a file",
    call(createUpload, {
      base64: "AAE=",
      content_type: "image/png",
      filename: "Q3 plan+a@.png",
      project: PROJECT,
    }),
    [`POST ${P}/uploads`],
  ],
  [
    "committing files",
    call(commitFiles, {
      actions: [{ action: "update", content: "x", file_path: FILE }],
      branch: BRANCH,
      message: "Fix",
      project: PROJECT,
    }),
    [`POST ${P}/repository/commits`],
  ],
  [
    "making a branch",
    call(createBranch, { name: BRANCH, project: PROJECT, ref: "main" }),
    [`POST ${P}/repository/branches`],
  ],
  [
    "deleting a branch",
    call(deleteBranch, { name: BRANCH, project: PROJECT }),
    [`DELETE ${P}/repository/branches/${BRANCH_SEGMENT}`],
  ],
  [
    "downloading a repository as zip",
    call(downloadRepo, { project: PROJECT }),
    [`GET ${P}/repository/archive.zip`],
  ],
  [
    "downloading a folder of a repository as tar.gz",
    call(downloadRepo, {
      format: "tar.gz",
      path: FILE,
      project: PROJECT,
      ref: BRANCH,
    }),
    [
      `GET ${P}/repository/archive.tar.gz?path=docs%2FQ3+plan%2Ba%40.md&sha=fix%2FQ3+plan%2Ba%40b`,
    ],
  ],
  [
    "downloading a job's artifacts",
    call(downloadArtifacts, { job_id: 5001, project: PROJECT }),
    [`GET ${P}/jobs/5001/artifacts`],
  ],
  // To-dos, events and variables.
  [
    "marking one to-do done",
    call(doneTodo, { id: 3 }),
    ["POST /api/v4/todos/3/mark_as_done"],
  ],
  [
    "listing a project's events",
    call(listEvents, { project: PROJECT }),
    [`GET ${P}/events?per_page=20`],
    empty,
  ],
  [
    "listing a project's variables",
    call(listVariables, { project: PROJECT }),
    [`GET ${P}/variables?per_page=20`],
    empty,
  ],
  [
    "creating a variable",
    call(setVariable, { key: "RELEASE_2", project: PROJECT, value: "1.2" }),
    [
      `GET ${P}/variables/RELEASE_2?filter%5Benvironment_scope%5D=*`,
      `POST ${P}/variables`,
    ],
    (sent: Sent) =>
      sent.method === "GET"
        ? { body: { message: "404 Variable Not Found" }, status: 404 }
        : ok(variable),
  ],
  [
    "changing a variable",
    call(setVariable, {
      environment_scope: "review/Q3 plan",
      key: "RELEASE_2",
      project: PROJECT,
      value: "1.3",
    }),
    [
      `GET ${P}/variables/RELEASE_2?filter%5Benvironment_scope%5D=review%2FQ3+plan`,
      `PUT ${P}/variables/RELEASE_2?filter%5Benvironment_scope%5D=review%2FQ3+plan`,
    ],
    ok(variable),
  ],
  [
    "deleting a variable",
    call(deleteVariable, { key: "RELEASE_2", project: PROJECT }),
    [`DELETE ${P}/variables/RELEASE_2`],
  ],
];

for (const [name, effect, expected, answer = ok({})] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = gitlab(answer);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
