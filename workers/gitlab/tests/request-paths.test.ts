// Where each function whose path is a template sends its requests, as connect fills the template:
// the exact method, path and query, through connect's stand-in. A project's or group's full path
// is one segment with its slashes as %2F, as are a branch, tag, commit, variable key and a file's
// path in the files API; a path inside a job's artifacts keeps its slashes, each part encoded.
// The changes that ask first are in changes.ts.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { wentTo } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiGet,
  compareRefs,
  diffMr,
  listMrCommits,
  doneTodo,
  downloadArtifacts,
  downloadExport,
  downloadFile,
  downloadRepo,
  findLinkedItems,
  jobArtifact,
  jobLog,
  latestArtifacts,
  listBranches,
  listCommits,
  listEvents,
  listIssueNotes,
  listIssues,
  listMembers,
  listMrDiscussions,
  listMrs,
  listPipelines,
  listReleases,
  listRepos,
  listTree,
  listVariables,
  readFile,
  searchCode,
  searchCommits,
  searchIssues,
  searchMrs,
  searchRepos,
  viewCommit,
  viewIssue,
  viewJob,
  viewMember,
  viewMr,
  viewPipeline,
  viewRelease,
  viewRepo,
  viewRules,
} from "../src/contracts.ts";
import {
  gitlab,
  gitlabWith,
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
  // Members: what follows the first two is in members.test.ts.
  [
    "viewing a member",
    call(viewMember, { project: PROJECT, username: "grace.hopper" }),
    [`GET ${P}`, "GET /api/v4/users?username=grace.hopper"],
    (sent: Sent) =>
      sent.path === P
        ? ok({
            ...project,
            namespace: { id: 3, kind: "group" },
          })
        : empty,
  ],
  [
    "listing who is in a project",
    call(listMembers, {
      page: 2,
      per_page: 5,
      project: PROJECT,
      search: "Ö A",
    }),
    [`GET ${P}/members/all?page=2&per_page=5&query=%C3%96+A`],
    empty,
  ],
  [
    "reading what protects a branch",
    call(viewRules, { name: "main", project: PROJECT }),
    [
      `GET ${P}`,
      `GET ${P}/protected_branches?per_page=100`,
      `GET ${P}/repository/branches?page=1&per_page=100&search=main`,
    ],
    (sent: Sent) => (sent.path === P ? ok(project) : empty),
  ],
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
    [
      `GET ${P}/merge_requests/12`,
      `GET ${P}/merge_requests/12/approvals`,
      `GET ${P}`,
      `GET ${P}/environments?page=1&per_page=100&states=available`,
      `GET ${P}/pipelines?per_page=100&sha=abc123`,
    ],
    (sent: Sent) =>
      sent.path.endsWith("/approvals")
        ? ok({ approved_by: [] })
        : ok(mergeRequest),
  ],
  [
    "reading a merge request's diff",
    call(diffMr, { iid: 12, project: PROJECT }),
    [
      `GET ${P}/merge_requests/12/versions?per_page=1`,
      `GET ${P}/merge_requests/12/diffs?per_page=20`,
    ],
    empty,
  ],
  [
    "reading a merge request's commits",
    call(listMrCommits, { iid: 12, project: PROJECT }),
    [`GET ${P}/merge_requests/12/commits?per_page=20`],
    empty,
  ],
  [
    "listing a merge request's threads",
    call(listMrDiscussions, { iid: 12, project: PROJECT }),
    [`GET ${P}/merge_requests/12/discussions?per_page=20`],
    empty,
  ],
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
      path: "/api/v4/projects/team%2Fengine/wikis/Q3%20plan%2Bdraft%40x",
    }),
    ["GET /api/v4/projects/team%2Fengine/wikis/Q3%20plan%2Bdraft%40x"],
  ],
  [
    "reading a REST path with brackets and a bar, encoded",
    call(apiGet, { path: "/api/v4/projects/42/wikis/a%5B1%5D%7Cb" }),
    ["GET /api/v4/projects/42/wikis/a%5B1%5D%7Cb"],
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
  [
    "downloading a package's file",
    call(downloadFile, {
      file_id: 9,
      kind: "package_file",
      package_id: 7,
      project: PROJECT,
    }),
    [`GET ${P}/packages/7/package_files/9/download`],
  ],
  [
    "downloading a generic package's file",
    call(downloadFile, {
      kind: "generic_package_file",
      package: "engine",
      path: "linux/engine Q3+a.zip",
      project: PROJECT,
      version: "1.2.0+b",
    }),
    [`GET ${P}/packages/generic/engine/1.2.0%2Bb/linux/engine%20Q3%2Ba.zip`],
  ],
  [
    "downloading an upload by its link",
    call(downloadFile, {
      filename: "Q3 plan+a.png",
      kind: "upload",
      project: PROJECT,
      secret: "ab12".repeat(8),
    }),
    [`GET ${P}/uploads/${"ab12".repeat(8)}/Q3%20plan%2Ba.png`],
  ],
  [
    "downloading a group's upload by its number",
    call(downloadFile, { group: GROUP, kind: "upload_by_id", upload_id: 3 }),
    [`GET ${G}/uploads/3`],
  ],
  [
    "downloading an LFS file",
    call(downloadFile, {
      kind: "lfs_file",
      path: FILE,
      project: PROJECT,
      ref: BRANCH,
    }),
    [
      `GET ${P}/repository/files/docs%2FQ3%20plan%2Ba%40.md/raw?lfs=true&ref=fix%2FQ3+plan%2Ba%40b`,
    ],
  ],
  [
    "downloading a project's export",
    call(downloadExport, { project: PROJECT }),
    [`GET ${P}/export/download`],
  ],
  [
    "downloading a group's avatar",
    call(downloadFile, { group: GROUP, kind: "avatar" }),
    [`GET ${G}/avatar`],
  ],
  [
    "downloading the latest artifacts of a branch",
    call(latestArtifacts, {
      job: "test: unit",
      project: PROJECT,
      ref: BRANCH,
    }),
    [
      `GET ${P}/jobs/artifacts/fix%2FQ3%20plan%2Ba%40b/download?job=test%3A+unit`,
    ],
  ],
  [
    "downloading one file of the latest artifacts of a branch",
    call(latestArtifacts, {
      job: "test",
      path: "coverage/Q3 plan+a@b/index.html",
      project: PROJECT,
      ref: BRANCH,
    }),
    [
      `GET ${P}/jobs/artifacts/fix%2FQ3%20plan%2Ba%40b/raw/coverage/Q3%20plan%2Ba%40b/index.html?job=test`,
    ],
  ],
  [
    "downloading one report of a job",
    call(downloadFile, {
      file_type: "sast",
      job_id: 5001,
      kind: "job_report",
      project: PROJECT,
    }),
    [`GET ${P}/jobs/5001/artifacts?file_type=sast`],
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
];

for (const [name, effect, expected, answer = ok({})] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = gitlab(answer);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}

test("finding a branch's merge requests reads the project, then asks GraphQL", async () => {
  const { run, sent } = gitlabWith(() => ok({ path_with_namespace: PROJECT }));
  await run(
    call(findLinkedItems, {
      branch: "fix/till",
      host: "gitlab.com",
      scope: PROJECT,
    })
  );
  assert.deepEqual(sent.map(wentTo), [`GET ${P}`, "POST /api/graphql"]);
});
