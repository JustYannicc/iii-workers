// Every function that asks the person first: what it is called with, what the person reads, what
// GitLab is asked before it, and what is sent.
import type { Answer, Sent } from "connect/testing";

import * as contracts from "../src/contracts.ts";
import { ruleOf, withRules } from "./branch-rules-world.ts";
import { change } from "./change.ts";
import type { Change } from "./change.ts";
import { workChanges } from "./changes-work.ts";
import {
  branch,
  commit,
  discussion,
  headOf,
  issue,
  job,
  mergeRequest,
  note,
  ok,
  pipeline,
  project,
  uploaded,
  user,
  variable,
  versionOf,
} from "./fixtures.ts";
import { grace, listed, members } from "./members-world.ts";

const P = "/api/v4/projects/team%2Fengine";
const account = "work";
const at = { account, project: "team/engine" };
const onMember = {
  ...at,
  name_now: "Grace Hopper",
  user_id: 8,
  username: "grace.hopper",
};
const onIssue = { ...at, iid: 3, title_now: "Broken" };
const onMr = { ...at, iid: 12, title_now: "Fix the thing" };
const onPipeline = { ...at, pipeline_id: 900, ref: "fix/thing" };
const onJob = { ...at, job_id: 5001, name: "test", ref: "fix/thing" };
const HEAD = "ab12".repeat(10);
const FILE = "docs/Q3 plan+a@.md";

const PEOPLE = new Map([
  ["ada", 7],
  ["grace.hopper", 8],
]);
/** What GitLab has at every path a change reads first. */
const there = ({ path, query }: Sent): Answer => {
  if (path === "/api/v4/users") {
    const id = PEOPLE.get(query?.username ?? "");
    return ok(id === undefined ? [] : [{ id, username: query?.username }]);
  }
  if (path.endsWith("/pipelines")) {
    return ok([]);
  }
  if (path.endsWith("/milestones")) {
    return ok([{ id: 21, title: "Q3 plan" }]);
  }
  if (path.includes("/discussions/")) {
    return ok(discussion);
  }
  const things: readonly (readonly [string, unknown])[] = [
    ["/wikis/", { content: "Old", format: "markdown", slug: "home" }],
    ["/issues/", issue],
    [
      "/merge_requests/",
      {
        ...mergeRequest,
        diff_refs: { base_sha: "b", head_sha: "h", start_sha: "s" },
        force_remove_source_branch: false,
        squash_on_merge: false,
      },
    ],
    ["/pipelines/", pipeline],
    ["/jobs/", job],
    ["/branches/", branch],
    ["/variables/", variable],
  ];
  return ok(things.find(([part]) => path.includes(part))?.[1] ?? project);
};
/** The same places, called and running on something else. */
const elsewhere = (sent: Sent): Answer => {
  const others: readonly (readonly [string, unknown])[] = [
    ["/issues/", { ...issue, title: "Other" }],
    ["/merge_requests/", { ...mergeRequest, title: "Other" }],
    ["/pipelines/", { ...pipeline, ref: "other" }],
    ["/jobs/", { ...job, name: "other" }],
  ];
  return ok(others.find(([part]) => sent.path.includes(part))?.[1]);
};
const invitation = { access_level: 20, invite_email: "grace@example.com" };
const noInvitation = ({ path }: Sent) =>
  ok(path === "/api/v4/user" ? user : []);
/** She asked to get into the project. */
const asked = (sent: Sent): Answer =>
  sent.path.endsWith("/access_requests") ? ok([grace]) : members()(sent);
/** What reading the rules asks. */
const READS_RULES = [`GET ${P}`, `GET ${P}/protected_branches?per_page=100`];
const onMain = {
  ...at,
  allow_force_push_now: false,
  covers_default: true,
  merge_now: "maintainers",
  name: "main",
  other_rules: [],
  push_now: "nobody",
} as const;
const missing = (sent: Sent): Answer =>
  sent.path.includes("/variables/")
    ? { body: { message: "404 Variable Not Found" }, status: 404 }
    : there(sent);

const USERS = "GET /api/v4/users?username=";
const MILESTONE = `GET ${P}/milestones?include_ancestors=true&title=Q3+plan`;

export const changes: readonly Change[] = [
  ...workChanges,
  change({
    answers: issue,
    contract: contracts.createIssueAny,
    describe: contracts.describeCreateIssueAny,
    expected: {
      bodies: [
        {
          assignee_ids: [7],
          confidential: true,
          description: "It breaks. cc @grace.hopper",
          due_date: "2099-12-31",
          labels: "bug,p1",
          milestone_id: 21,
          title: "Broken",
        },
      ],
      line: 'Open issue "Broken" in team/engine, confidential, assignees @ada, description "It breaks. cc @gr…", labels "bug", "p1" (new?), milestone "Q3 plan", due 2099-12-31. They can read it. Mails before due. Tells @grace.hopper, watchers, label followers. As work',
      paths: [`${USERS}ada`, MILESTONE, `POST ${P}/issues`],
    },
    has: there,
    input: {
      ...at,
      assignees: ["ada"],
      confidential: true,
      description: "It breaks. cc @grace.hopper",
      due_date: "2099-12-31",
      labels: ["bug", "p1"],
      milestone: "Q3 plan",
      title: "Broken",
    },
    other: () => ok([]),
  }),
  change({
    answers: issue,
    contract: contracts.editIssueAny,
    describe: contracts.describeEditIssueAny,
    expected: {
      bodies: [
        {
          add_labels: "bug",
          assignee_ids: [],
          confidential: false,
          due_date: "",
          milestone_id: 0,
          state_event: "reopen",
          title: "Still broken",
        },
      ],
      line: 'Change GitLab issue #3 "Broken" of team/engine: reopen, title "Still broken", not confidential, assignees now nobody, label "bug" (made if missing), no milestone, no due date. Tells followers, label followers, those before. As "work"',
      paths: [`GET ${P}/issues/3`, `PUT ${P}/issues/3`],
    },
    has: there,
    input: {
      ...onIssue,
      add_labels: ["bug"],
      assignees: [],
      confidential: false,
      due_date: null,
      milestone: null,
      state: "reopen",
      title: "Still broken",
    },
    other: elsewhere,
  }),
  change({
    answers: { ...issue, ...note },
    contract: contracts.closeIssueAny,
    describe: contracts.describeCloseIssueAny,
    expected: {
      bodies: [{ body: "Fixed in !12" }, { state_event: "close" }],
      line: 'Close GitLab issue #3 "Broken" of team/engine, commenting "Fixed in !12". Tells followers. As account "work"',
      paths: [
        `GET ${P}/issues/3`,
        `POST ${P}/issues/3/notes`,
        `PUT ${P}/issues/3`,
      ],
    },
    has: there,
    input: { ...onIssue, comment: "Fixed in !12" },
    other: elsewhere,
  }),
  change({
    answers: note,
    contract: contracts.commentIssueAny,
    describe: contracts.describeCommentIssueAny,
    expected: {
      bodies: [{ body: "Seen by @ada and @team/ops." }],
      line: 'Comment "Seen by @ada and @team/ops." on GitLab issue #3 "Broken" of team/engine. Tells @ada, @team/ops, followers. As account "work"',
      paths: [`GET ${P}/issues/3`, `POST ${P}/issues/3/notes`],
    },
    has: there,
    input: { ...onIssue, body: "Seen by @ada and @team/ops." },
    other: elsewhere,
  }),
  change({
    answers: mergeRequest,
    contract: contracts.createMrAny,
    describe: contracts.describeCreateMrAny,
    expected: {
      bodies: [
        {
          description: "Closes #4",
          remove_source_branch: false,
          reviewer_ids: [8],
          source_branch: "fix/thing",
          target_branch: "main",
          target_project_id: 42,
          title: "Fix the thing",
        },
      ],
      line: 'Open MR "Fix the thing" in team/engine from fix/thing into its default branch, reviewers @grace.hopper, description "Closes #4", may squash, keeps its branch. Merging may close #4. May deploy, use paid CI. Tells watchers. As "work"',
      paths: [`${USERS}grace.hopper`, `GET ${P}`, `POST ${P}/merge_requests`],
    },
    has: there,
    input: {
      ...at,
      description: "Closes #4",
      reviewers: ["grace.hopper"],
      source_branch: "fix/thing",
      title: "Fix the thing",
    },
    other: () => ok([]),
  }),
  change({
    answers: mergeRequest,
    contract: contracts.editMrAny,
    describe: contracts.describeEditMrAny,
    expected: {
      bodies: [
        {
          assignee_ids: [7],
          reviewer_ids: [7, 8],
          state_event: "close",
          target_branch: "next",
        },
      ],
      line: 'Change team/engine!12 "Fix the thing": close, into "next", assignees now @ada, reviewers now @ada, @grace.hopper. UNDOES SET MERGE+APPROVALS, STOPS ENVS, FORK GETS SECRETS, MAY DEPLOY, PAID CI, FREE KEEPS FIRST, TELLS FOLLOWERS, FORMER. As work',
      paths: [
        `GET ${P}/merge_requests/12`,
        `${USERS}ada`,
        `${USERS}ada`,
        `${USERS}grace.hopper`,
        `PUT ${P}/merge_requests/12`,
      ],
    },
    has: there,
    input: {
      ...onMr,
      assignees: ["ada"],
      reviewers: ["ada", "grace.hopper"],
      state: "close",
      target_branch: "next",
    },
    other: elsewhere,
  }),
  change({
    answers: mergeRequest,
    contract: contracts.editMrAny,
    describe: contracts.describeEditMrAny,
    expected: {
      bodies: [{ remove_labels: "bug", title: "Ship it" }],
      line: 'Change GitLab MR !12 "Fix the thing" of team/engine: title "Ship it", unlabel "bug". If set to, it then merges by itself. May deploy, use paid CI. Tells followers. As account "work"',
      paths: [`GET ${P}/merge_requests/12`, `PUT ${P}/merge_requests/12`],
    },
    has: there,
    input: { ...onMr, remove_labels: ["bug"], title: "Ship it" },
    other: elsewhere,
  }),
  change({
    answers: mergeRequest,
    contract: contracts.mergeMrAny,
    describe: contracts.describeMergeMrAny,
    expected: {
      bodies: [
        {
          auto_merge: true,
          merge_when_pipeline_succeeds: true,
          sha: HEAD,
          should_remove_source_branch: true,
        },
      ],
      line: 'Merge team/engine!12 "Fix the thing" into "main" after CI at ab12ab1, no checks. Ends branch, issues, envs. May squash, move/cancel/merge MRs, deploy, use paid CI, stop CI. Tells followers, MRs. As work',
      paths: [
        `GET ${P}/merge_requests/12`,
        `GET ${P}`,
        `GET ${P}/environments?page=1&per_page=100&states=available`,
        `GET ${P}/pipelines?per_page=100&sha=abc123`,
        `GET ${P}/merge_requests/12`,
        `PUT ${P}/merge_requests/12/merge`,
      ],
    },
    has: there,
    input: {
      ...onMr,
      checks: "none",
      into: "main",
      remove_source_branch: true,
      sha: HEAD,
      when_pipeline_succeeds: true,
    },
    other: (sent) => ({
      ...there(sent),
      body: { ...mergeRequest, target_branch: "production" },
    }),
  }),
  change({
    answers: {},
    contract: contracts.approveMrAny,
    describe: contracts.describeApproveMrAny,
    expected: {
      bodies: [{ sha: HEAD }],
      line: 'Approve GitLab MR !12 "Fix the thing" of team/engine at ab12ab12…. If set to, it then merges by itself. May deploy, use paid CI. Tells followers. As account "work"',
      paths: [
        `GET ${P}/merge_requests/12`,
        `POST ${P}/merge_requests/12/approve`,
      ],
    },
    has: there,
    input: { ...onMr, sha: HEAD },
    other: elsewhere,
  }),
  change({
    answers: {},
    contract: contracts.approveMrAny,
    describe: contracts.describeApproveMrAny,
    expected: {
      bodies: [undefined],
      line: 'Take back the approval of GitLab MR !12 "Fix the thing" of team/engine. Tells followers. As account "work"',
      paths: [
        `GET ${P}/merge_requests/12`,
        `POST ${P}/merge_requests/12/unapprove`,
      ],
    },
    has: there,
    input: { ...onMr, revoke: true },
    other: elsewhere,
  }),
  change({
    answers: discussion,
    contract: contracts.commentMrAny,
    describe: contracts.describeCommentMrAny,
    expected: {
      bodies: [
        {
          body: "Why this?",
          position: {
            base_sha: "b",
            head_sha: "h",
            new_line: 20,
            new_path: "src/a.ts",
            old_line: 18,
            old_path: "src/old.ts",
            position_type: "text",
            start_sha: "s",
          },
        },
      ],
      line: 'Comment "Why this?" on GitLab MR !12 "Fix the thing" of team/engine, at "src/a.ts", line 20, line 18 before, then called "src/old.ts", in its newest diff, later pushes too. Tells followers. As account "work"',
      paths: [
        `GET ${P}/merge_requests/12`,
        `POST ${P}/merge_requests/12/discussions`,
      ],
    },
    has: there,
    input: {
      ...onMr,
      body: "Why this?",
      line: 20,
      old_line: 18,
      old_path: "src/old.ts",
      path: "src/a.ts",
    },
    other: elsewhere,
  }),
  // The same on the diff that was read, which is no longer the newest.
  change({
    answers: discussion,
    contract: contracts.commentMrAny,
    describe: contracts.describeCommentMrAny,
    expected: {
      bodies: [
        {
          body: "Why this?",
          position: {
            base_sha: "base2",
            head_sha: headOf(2),
            new_line: 18,
            new_path: "src/a.ts",
            old_path: "src/a.ts",
            position_type: "text",
            start_sha: "start2",
          },
        },
      ],
      line: 'Comment "Why this?" on GitLab MR !12 "Fix the thing" of team/engine, at "src/a.ts", line 18, in its diff at 22222222…, diff version 2. Tells followers. As account "work"',
      paths: [
        `GET ${P}/merge_requests/12`,
        `GET ${P}/merge_requests/12/versions?page=1&per_page=100`,
        `POST ${P}/merge_requests/12/discussions`,
      ],
    },
    has: (sent) =>
      sent.path.endsWith("/versions")
        ? ok([versionOf(3), versionOf(2), versionOf(1)])
        : there(sent),
    input: {
      ...onMr,
      body: "Why this?",
      line: 18,
      path: "src/a.ts",
      sha: headOf(2),
      version: 2,
    },
    other: elsewhere,
  }),
  change({
    answers: discussion,
    contract: contracts.replyMrAny,
    describe: contracts.describeReplyMrAny,
    expected: {
      bodies: [{ body: "Done." }, { resolved: true }],
      line: 'Answer "Done." in and resolve the thread @ada began "Why this?" (6a9c1750…) on GitLab MR !12 "Fix the thing" of team/engine. If set to, it then merges by itself. May deploy, use paid CI. Tells followers. As account "work"',
      paths: [
        `GET ${P}/merge_requests/12`,
        `GET ${P}/merge_requests/12/discussions/${discussion.id}`,
        `POST ${P}/merge_requests/12/discussions/${discussion.id}/notes`,
        `PUT ${P}/merge_requests/12/discussions/${discussion.id}`,
      ],
    },
    has: there,
    input: {
      ...onMr,
      body: "Done.",
      discussion_id: discussion.id,
      resolve: true,
      thread_author: "ada",
      thread_starts_with: "Why this?",
    },
    other: (sent) =>
      sent.path.includes("/discussions/")
        ? ok({
            ...discussion,
            notes: discussion.notes.map((one) => ({
              ...one,
              author: { ...user, username: "eve" },
            })),
          })
        : there(sent),
  }),
  change({
    answers: pipeline,
    contract: contracts.runPipeline,
    describe: contracts.describeRunPipeline,
    expected: {
      bodies: [{ ref: "main", variables: [{ key: "DEPLOY", value: "1" }] }],
      line: 'Start a GitLab pipeline of team/engine on "main" with DEPLOY="1". A set merge may follow. May deploy, use paid CI, stop older pipelines. As account "work"',
      paths: [`POST ${P}/pipeline`],
    },
    input: { ...at, ref: "main", variables: { DEPLOY: "1" } },
  }),
  change({
    answers: pipeline,
    contract: contracts.retryPipeline,
    describe: contracts.describeRetryPipeline,
    expected: {
      bodies: [undefined],
      line: 'Run the failed and cancelled jobs of GitLab pipeline 900 of team/engine on "fix/thing" again. A set merge may follow. May deploy, use paid CI. As account "work"',
      paths: [`GET ${P}/pipelines/900`, `POST ${P}/pipelines/900/retry`],
    },
    has: there,
    input: onPipeline,
    other: elsewhere,
  }),
  change({
    answers: pipeline,
    contract: contracts.cancelPipeline,
    describe: contracts.describeCancelPipeline,
    expected: {
      bodies: [undefined],
      line: 'Cancel GitLab pipeline 900 of team/engine on "fix/thing", and those it started. A deploy it is doing stops halfway. A set merge may follow. May deploy, use paid CI. As account "work"',
      paths: [`GET ${P}/pipelines/900`, `POST ${P}/pipelines/900/cancel`],
    },
    has: there,
    input: onPipeline,
    other: elsewhere,
  }),
  change({
    answers: job,
    contract: contracts.retryJob,
    describe: contracts.describeRetryJob,
    expected: {
      bodies: [undefined],
      line: 'Run GitLab job "test" (5001) of team/engine on "fix/thing" again. A set merge may follow. May deploy, use paid CI. As account "work"',
      paths: [`GET ${P}/jobs/5001`, `POST ${P}/jobs/5001/retry`],
    },
    has: there,
    input: onJob,
    other: elsewhere,
  }),
  change({
    answers: job,
    contract: contracts.cancelJob,
    describe: contracts.describeCancelJob,
    expected: {
      bodies: [undefined],
      line: 'Cancel GitLab job "test" (5001) of team/engine on "fix/thing". A deploy it is doing stops halfway. A set merge may follow. May deploy, use paid CI. As account "work"',
      paths: [`GET ${P}/jobs/5001`, `POST ${P}/jobs/5001/cancel`],
    },
    has: there,
    input: onJob,
    other: elsewhere,
  }),
  change({
    answers: job,
    contract: contracts.playJob,
    describe: contracts.describePlayJob,
    expected: {
      bodies: [{ job_variables_attributes: [{ key: "TARGET", value: "eu" }] }],
      line: 'Start GitLab job "test" (5001) of team/engine on "fix/thing" with TARGET="eu". A set merge may follow. May deploy, use paid CI. As account "work"',
      paths: [`GET ${P}/jobs/5001`, `POST ${P}/jobs/5001/play`],
    },
    has: there,
    input: { ...onJob, variables: { TARGET: "eu" } },
    other: elsewhere,
  }),
  change({
    answers: commit,
    contract: contracts.commitFilesAny,
    describe: contracts.describeCommitFilesAny,
    expected: {
      bodies: [
        {
          actions: [
            { action: "update", content: "x", file_path: FILE },
            { action: "move", file_path: "b/c.txt", previous_path: "c.txt" },
            {
              action: "create",
              content: "AAE=",
              encoding: "base64",
              file_path: "d.bin",
            },
          ],
          branch: "fix",
          commit_message: "Fix, closes #4",
          start_branch: "main",
        },
      ],
      line: 'Commit "Fix, closes #4" to "fix" (new, from "main") of team/engine: update "docs/Q3 plan+a@.md" as "x", move c.txt to b/c.txt, create d.bin as 2 bytes. On the default branch it may close #4. May merge, deploy, use paid CI. As "work"',
      // Which project it is, for whether a path is a folder there.
      paths: [`GET ${P}`, `POST ${P}/repository/commits`],
    },
    input: {
      ...at,
      actions: [
        { action: "update", content: "x", file_path: FILE },
        { action: "move", file_path: "b/c.txt", previous_path: "c.txt" },
        { action: "create", base64: true, content: "AAE=", file_path: "d.bin" },
      ],
      branch: "fix",
      message: "Fix, closes #4",
      start_branch: "main",
    },
    needsWhole: true,
  }),
  change({
    answers: branch,
    contract: contracts.createBranchAny,
    describe: contracts.describeCreateBranchAny,
    expected: {
      bodies: [{ branch: "fix/Q3 plan+a@b", ref: "main" }],
      line: 'Make the branch "fix/Q3 plan+a@b" of GitLab team/engine from "main". A set merge into it may go. May deploy, use paid CI. As account "work"',
      paths: [`POST ${P}/repository/branches`],
    },
    input: { ...at, name: "fix/Q3 plan+a@b", ref: "main" },
    keepsName: true,
  }),
  change({
    answers: {},
    contract: contracts.deleteBranch,
    describe: contracts.describeDeleteBranch,
    expected: {
      bodies: [undefined],
      line: 'Delete the branch "fix/Q3 plan+a@b" of GitLab team/engine for good. MRs from it close, those into it lose their target, its environments stop. May deploy, use paid CI. As account "work"',
      paths: [
        `GET ${P}/repository/branches/fix%2FQ3%20plan%2Ba%40b`,
        `DELETE ${P}/repository/branches/fix%2FQ3%20plan%2Ba%40b`,
      ],
    },
    has: there,
    input: { ...at, name: "fix/Q3 plan+a@b" },
    keepsName: true,
  }),
  change({
    answers: uploaded,
    contract: contracts.createUpload,
    describe: contracts.describeCreateUpload,
    expected: {
      bodies: [undefined],
      line: 'Upload the file "shot.png" (image/png, 4 bytes) to GitLab team/engine: everyone who sees the project can open it. As account "work"',
      paths: [`GET ${P}`, `POST ${P}/uploads`],
    },
    has: there,
    input: {
      ...at,
      base64: "iVBORw==",
      can_open: "whoever_sees_the_project",
      content_type: "image/png",
      filename: "shot.png",
    },
    other: () => ok({ ...project, visibility: "public" }),
  }),
  change({
    answers: variable,
    contract: contracts.setVariable,
    describe: contracts.describeSetVariable,
    expected: {
      bodies: [{ environment_scope: "*", key: "RELEASE", value: "1.3" }],
      line: 'Set the CI/CD variable RELEASE of GitLab team/engine, for all environments, to "1.3"; the value it REPLACES is gone for good. Everyone\'s next pipelines use it. As account "work"',
      paths: [
        `GET ${P}/variables/RELEASE?filter%5Benvironment_scope%5D=*`,
        `PUT ${P}/variables/RELEASE?filter%5Benvironment_scope%5D=*`,
      ],
    },
    has: there,
    input: { ...at, key: "RELEASE", replaces: true, value: "1.3" },
    other: missing,
  }),
  change({
    answers: variable,
    contract: contracts.setVariable,
    describe: contracts.describeSetVariable,
    expected: {
      bodies: [
        { environment_scope: "review/Q3 plan", key: "RELEASE", value: "1.2" },
      ],
      line: 'Set the CI/CD variable RELEASE of GitLab team/engine, for the environments "review/Q3 plan", to "1.2", NOT protected: every branch gets it, $ in it expanded, shown in job logs. Everyone\'s next pipelines use it. As account "work"',
      paths: [
        `GET ${P}/variables/RELEASE?filter%5Benvironment_scope%5D=review%2FQ3+plan`,
        `POST ${P}/variables`,
      ],
    },
    has: missing,
    input: {
      ...at,
      environment_scope: "review/Q3 plan",
      key: "RELEASE",
      replaces: false,
      value: "1.2",
    },
    other: there,
  }),
  change({
    answers: {},
    contract: contracts.deleteVariable,
    describe: contracts.describeDeleteVariable,
    expected: {
      bodies: [undefined],
      line: 'Delete the CI/CD variable RELEASE of GitLab team/engine, for all environments, for good, its value with it. Everyone\'s next pipelines do without it, or take another of that name. As account "work"',
      paths: [
        `GET ${P}/variables/RELEASE?filter%5Benvironment_scope%5D=*`,
        `DELETE ${P}/variables/RELEASE?filter%5Benvironment_scope%5D=*`,
      ],
    },
    has: there,
    input: { ...at, key: "RELEASE" },
  }),
  change({
    answers: listed(30, { expires_at: "2099-03-31" }),
    contract: contracts.addMember,
    describe: contracts.describeAddMember,
    expected: {
      bodies: [{ access_level: 30, expires_at: "2099-03-31", user_id: 8 }],
      line: 'Add @grace.hopper ("Grace Hopper", id 8) to team/engine as Developer until 2099-03-31. Can read its code and confidential issues, push, run pipelines. May take a paid seat. May mail them. As "work"',
      paths: [`${USERS}grace.hopper`, `POST ${P}/members`],
    },
    has: members(),
    input: { ...onMember, expires_at: "2099-03-31", role: "developer" },
    other: members({ people: [] }),
  }),
  change({
    answers: listed(20),
    contract: contracts.changeMember,
    describe: contracts.describeChangeMember,
    expected: {
      bodies: [{ access_level: 20, expires_at: null }],
      line: 'Make @grace.hopper ("Grace Hopper", id 8) Reporter instead of Developer in GitLab team/engine, with no end. They can read all its code and issues, confidential ones too. A group may still give them more. GitLab may mail them. As account "work"',
      paths: [
        `${USERS}grace.hopper`,
        "GET /api/v4/user",
        `GET ${P}/members/8`,
        `PUT ${P}/members/8`,
      ],
    },
    has: members(),
    input: {
      ...onMember,
      expires_at: null,
      expires_at_now: null,
      role: "reporter",
      role_now: "developer",
    },
    other: members({ direct: listed(40) }),
  }),
  change({
    answers: null,
    contract: contracts.removeMember,
    describe: contracts.describeRemoveMember,
    expected: {
      bodies: [undefined],
      line: 'Remove @grace.hopper ("Grace Hopper", id 8), Developer until now, from team/engine. As a member they can no longer open it. Ends invitations they sent, on-call shifts, escalations to them. As "work"',
      paths: [
        `${USERS}grace.hopper`,
        "GET /api/v4/user",
        `GET ${P}/members/8`,
        `GET ${P}`,
        `GET ${P}/groups?per_page=100&with_shared=true`,
        "GET /api/v4/version",
        "GET /api/v4/user",
        "GET /api/v4/groups/3/members/all/7",
        "GET /api/v4/groups/3/members/all/8",
        `DELETE ${P}/members/8`,
        `GET ${P}/members/all/8`,
      ],
    },
    has: members(),
    input: {
      ...onMember,
      role_now: "developer",
      through_groups: "none",
      visibility: "private",
    },
    other: members({ project: { visibility: "public" } }),
  }),
  change({
    answers: { status: "success" },
    contract: contracts.createInvitation,
    describe: contracts.describeCreateInvitation,
    expected: {
      bodies: [{ access_level: 20, email: "grace@example.com" }],
      line: 'Invite "grace@example.com" to team/engine as Reporter with no end. Its link lets anybody in. An account of that address gets this role and end instead of its own. Can read its code and confidential issues. May take a paid seat. As "work"',
      paths: [
        "GET /api/v4/user",
        "GET /api/v4/user/emails?per_page=100",
        `GET ${P}/members?query=grace%40example.com`,
        `GET ${P}/invitations?query=grace%40example.com`,
        `POST ${P}/invitations`,
        `GET ${P}/invitations?query=grace%40example.com`,
      ],
    },
    has: noInvitation,
    input: {
      ...at,
      email: "grace@example.com",
      expires_at: null,
      role: "reporter",
    },
    other: (sent) =>
      sent.path.endsWith("/invitations")
        ? ok([invitation])
        : noInvitation(sent),
  }),
  change({
    answers: null,
    contract: contracts.deleteInvitation,
    describe: contracts.describeDeleteInvitation,
    expected: {
      bodies: [undefined],
      line: 'Take back the invitation for "grace@example.com" to GitLab team/engine as Reporter. The link in its mail stops working. GitLab does not tell them. As account "work"',
      paths: [
        `GET ${P}/invitations?query=grace%40example.com`,
        `DELETE ${P}/invitations/grace%40example.com`,
      ],
    },
    has: () => ok([invitation]),
    input: { ...at, email: "grace@example.com", role_now: "reporter" },
    other: () => ok([{ ...invitation, access_level: 40 }]),
  }),
  change({
    answers: listed(30),
    contract: contracts.approveRequest,
    describe: contracts.describeApproveRequest,
    expected: {
      bodies: [{ access_level: 30 }],
      line: 'Let @grace.hopper ("Grace Hopper", id 8), who asked for it, into team/engine as Developer with no end. Can read its code and confidential issues, push, run pipelines. May take a paid seat. May mail them. As "work"',
      paths: [
        `${USERS}grace.hopper`,
        `GET ${P}/access_requests?page=1&per_page=100`,
        `PUT ${P}/access_requests/8/approve`,
        `GET ${P}/members/8`,
      ],
    },
    has: asked,
    input: { ...onMember, role: "developer" },
    other: (sent) =>
      sent.path.endsWith("/access_requests")
        ? ok([])
        : members({ direct: null })(sent),
  }),
  change({
    answers: null,
    contract: contracts.denyRequest,
    describe: contracts.describeDenyRequest,
    expected: {
      bodies: [undefined],
      line: 'Turn down @grace.hopper ("Grace Hopper", id 8), who asked to get into GitLab team/engine. GitLab may mail them. They can ask again. As account "work"',
      paths: [
        `${USERS}grace.hopper`,
        `GET ${P}/access_requests?page=1&per_page=100`,
        `DELETE ${P}/access_requests/8`,
      ],
    },
    has: asked,
    input: onMember,
    other: () => ok([]),
  }),
  change({
    answers: ruleOf("release/*", 0, 30),
    contract: contracts.protectBranchAny,
    describe: contracts.describeProtectBranchAny,
    expected: {
      bodies: [
        {
          allow_force_push: false,
          merge_access_level: 30,
          name: "release/*",
          push_access_level: 0,
        },
      ],
      line: 'Protect "release/*" of GitLab team/engine (new branches too). Push: nobody. Merge: Developers and up. No force push. Its pipelines get the protected CI/CD variables. As account "work"',
      paths: [...READS_RULES, `POST ${P}/protected_branches`],
    },
    has: withRules(ruleOf("main", 0, 40)),
    input: {
      ...at,
      allow_force_push: false,
      covers_default: false,
      merge: "developers",
      name: "release/*",
      other_rules: [],
      push: "nobody",
    },
    other: withRules(ruleOf("*", 40, 40)),
    keepsName: true,
  }),
  change({
    answers: ruleOf("main", 30, 40),
    contract: contracts.changeRule,
    describe: contracts.describeChangeRule,
    expected: {
      bodies: [
        {
          allow_force_push: false,
          allowed_to_push: [{ access_level: 30, id: 1 }],
        },
      ],
      line: 'Change the protection of "main" of GitLab team/engine, its default branch. Push: Developers and up instead of nobody. Merge: Maintainers and up (and who may push) instead of Maintainers and up. Force push: no, as before. As account "work"',
      paths: [...READS_RULES, `PATCH ${P}/protected_branches/main`],
    },
    has: withRules(ruleOf("main", 0, 40)),
    input: {
      ...onMain,
      allow_force_push: false,
      merge: "maintainers",
      push: "developers",
    },
    other: withRules(ruleOf("main", 40, 40)),
    keepsName: true,
  }),
  change({
    answers: null,
    contract: contracts.unprotectBranch,
    describe: contracts.describeUnprotectBranch,
    expected: {
      bodies: [undefined],
      line: 'Unprotect "main" of team/engine, its default branch. Until now: push nobody, merge Maintainers and up. Every Developer and up can then push and force push. Its CI loses the protected variables. Any approval rules end, or spread to every branch. As "work"',
      paths: [...READS_RULES, `DELETE ${P}/protected_branches/main`],
    },
    has: withRules(ruleOf("main", 0, 40)),
    input: onMain,
    other: withRules(ruleOf("main", 0, 40, { allow_force_push: true })),
    keepsName: true,
  }),
  change({
    answers: { ...project, namespace: { id: 9, kind: "group" } },
    contract: contracts.createInGroup,
    describe: contracts.describeCreateInGroup,
    expected: {
      bodies: [
        {
          initialize_with_readme: false,
          name: "New engine",
          namespace_id: 9,
          path: "new-engine",
          visibility: "private",
        },
      ],
      line: 'Make the private GitLab project team/new-engine ("New engine"), empty. Everybody with access to the group can open it at once, each in their role there. As account "work"',
      paths: [
        "GET /api/v4/namespaces/team",
        "GET /api/v4/projects/team%2Fnew-engine",
        "POST /api/v4/projects",
      ],
    },
    has: ({ path }) =>
      path.includes("/namespaces/")
        ? ok({ full_path: "team", id: 9, kind: "group" })
        : { body: {}, status: 404 },
    input: {
      account,
      group: "team",
      name: "New engine",
      path: "new-engine",
      readme: false,
    },
    other: () => ok({ full_path: "team", id: 9, kind: "user" }),
  }),
  change({
    answers: { archived: true },
    contract: contracts.archiveProjectAny,
    describe: contracts.describeArchiveProjectAny,
    expected: {
      bodies: [undefined],
      line: 'Archive team/engine. Nobody can change anything in it until it is brought back. Ends any website, domains, MRs with forks (tells those in them), maybe its fork links for good. Stops schedules, mirrors. As "work"',
      paths: [`POST ${P}/archive`],
    },
    input: at,
  }),
  change({
    answers: { archived: false },
    contract: contracts.unarchiveProject,
    describe: contracts.describeUnarchiveProject,
    expected: {
      bodies: [undefined],
      line: 'Bring team/engine back from the archive. It can be changed again. Its schedules and pull mirrors run by themselves. May deploy, use paid CI. Its website and domains stay gone. As "work"',
      paths: [`POST ${P}/unarchive`],
    },
    input: at,
  }),
  change({
    answers: { ...project, path_with_namespace: "team/engine-2027" },
    contract: contracts.changeAddress,
    describe: contracts.describeChangeAddress,
    expected: {
      bodies: [{ path: "engine-2027" }],
      line: "Change the address of team/engine to …/engine-2027. Now breaks others' CI and images, maybe website links, cloud logins. Old links and clones work till another project takes it. Tells its owners, maintainers. As work",
      paths: [
        `GET ${P}`,
        `GET ${P}-2027`,
        "GET /api/v4/namespaces/team%2Fengine-2027",
        "PUT /api/v4/projects/42",
      ],
    },
    has: ({ path }) => (path === P ? ok(project) : { body: {}, status: 404 }),
    input: { ...at, path: "engine-2027" },
    other: () => ok({ ...project, path_with_namespace: "team/motor" }),
  }),
  change({
    answers: { ...project, wiki_access_level: "enabled" },
    contract: contracts.changeFeatures,
    describe: contracts.describeChangeFeatures,
    expected: {
      bodies: [{ wiki_access_level: "enabled" }],
      line: 'Change who can use what in GitLab team/engine (public): wiki for anybody, signed in or not, instead of members only. People outside the project can then read what is there already too. As account "work"',
      paths: [`GET ${P}`, "PUT /api/v4/projects/42"],
    },
    has: () =>
      ok({ ...project, visibility: "public", wiki_access_level: "private" }),
    input: {
      ...at,
      changes: [{ feature: "wiki", now: "private", to: "enabled" }],
      visibility_now: "public",
    },
    other: () =>
      ok({ ...project, visibility: "public", wiki_access_level: "disabled" }),
  }),
  change({
    answers: {
      merge_method: "ff",
      only_allow_merge_if_pipeline_succeeds: true,
    },
    contract: contracts.changeMerging,
    describe: contracts.describeChangeMerging,
    expected: {
      bodies: [
        { merge_method: "ff", only_allow_merge_if_pipeline_succeeds: true },
      ],
      line: 'Change how team/engine merges: fast-forward instead of merge commit, only with a passed pipeline. Where no pipeline runs, nothing can be merged. Merge requests behind their target need a rebase first. It holds for everybody who works in it. As "work"',
      paths: [`GET ${P}`, "PUT /api/v4/projects/42"],
    },
    has: () =>
      ok({
        ...project,
        merge_method: "merge",
        only_allow_merge_if_pipeline_succeeds: false,
      }),
    input: {
      ...at,
      merge_method: "ff",
      merge_method_now: "merge",
      only_allow_merge_if_pipeline_succeeds: true,
    },
    other: () =>
      ok({
        ...project,
        merge_method: "merge",
        only_allow_merge_if_pipeline_succeeds: true,
      }),
  }),
  change({
    answers: { message: "202 Accepted" },
    contract: contracts.deleteProject,
    describe: contracts.describeDeleteProject,
    expected: {
      bodies: [undefined],
      line: `Delete team/engine ("engine"). Gone for good in 1-90 days (GitLab.com: 30), till then owners can undo it. Now read-only, no schedules; new address breaks others' CI and images. Tells owners, maybe maintainers. As work`,
      paths: [
        "GET /api/v4/metadata",
        `GET ${P}`,
        "DELETE /api/v4/projects/42",
        "GET /api/v4/projects/42",
      ],
    },
    has: ({ path }) =>
      ok(path === "/api/v4/metadata" ? { version: "19.8.0-pre" } : project),
    input: { ...at, name_now: "engine" },
    other: ({ path }) =>
      ok(
        path === "/api/v4/metadata"
          ? { version: "19.8.0-pre" }
          : { ...project, name: "Other" }
      ),
  }),
  change({
    answers: project,
    contract: contracts.restoreProject,
    describe: contracts.describeRestoreProject,
    expected: {
      bodies: [undefined],
      line: "Do not delete team/engine-deletion_scheduled-42, bring it back. Old address again, or longer if taken. It can be changed again, schedules and mirrors run. May deploy, use paid CI. Tells its owners, maintainers. As work",
      paths: [
        `GET ${P}-deletion_scheduled-42`,
        "POST /api/v4/projects/42/restore",
      ],
    },
    has: () =>
      ok({
        ...project,
        marked_for_deletion_on: "2026-12-26",
        path_with_namespace: "team/engine-deletion_scheduled-42",
      }),
    input: { account, project: "team/engine-deletion_scheduled-42" },
    other: () => ok({ ...project, marked_for_deletion_on: "2026-12-26" }),
  }),
  change({
    answers: project,
    contract: contracts.editProjectAny,
    describe: contracts.describeEditProjectAny,
    expected: {
      bodies: [{ name: "Engine 2027", topics: ["go"] }],
      line: 'Change GitLab team/engine ("engine"), name "Engine 2027", topics now "go". Makes the topic "go", whose name anybody can read, signed in or not, for good. Its address stays. As account "work"',
      paths: [
        `GET ${P}`,
        "GET /api/v4/topics?per_page=100&search=go",
        `PUT ${P}`,
      ],
    },
    has: (sent) =>
      sent.path === P ? ok({ ...project, topics: [] }) : there(sent),
    input: {
      ...at,
      name: "Engine 2027",
      name_now: "engine",
      new_topics: ["go"],
      topics: ["go"],
      topics_now: [],
    },
    other: () => ok({ ...project, name: "Other" }),
  }),
  change({
    answers: { slug: "home" },
    contract: contracts.api,
    describe: contracts.describeApi,
    expected: {
      bodies: [{ content: "# Home", format: "markdown", title: "Home" }],
      line: 'GitLab: Change the page "home" in the wiki of team/engine: content "# Home", format markdown, title "Home". All who see the wiki read it. A new title moves the pages below it too. As account "work"',
      paths: [`GET ${P}/wikis/home`, `PUT ${P}/wikis/home`],
    },
    has: there,
    input: {
      account,
      body: { content: "# Home", format: "markdown", title: "Home" },
      method: "PUT",
      path: `${P}/wikis/home`,
    },
  }),
];
