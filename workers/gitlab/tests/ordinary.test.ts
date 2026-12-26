// At ordinary lengths a line is in small letters, which read more easily: the capitals the README
// explains are for long names.
import assert from "node:assert/strict";

import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { lineOf } from "./change.ts";

/** A project of 25 characters, a branch of 20, a title of 20. */
const project = "company/platform/engine-a";
const branch = "feature/faster-start";
const title = "Make it start faster";

const onMr = { iid: 1234, project, title_now: title };
const merge = {
  ...onMr,
  checks: "passed",
  into: branch,
  remove_source_branch: true,
};
const onIssue = { iid: 1234, project, title_now: title };
const onRule = {
  allow_force_push_now: false,
  covers_default: true,
  merge_now: "maintainers",
  name: "main",
  other_rules: [],
  project,
  push_now: "nobody",
} as const;
const onMember = {
  name_now: "Grace Hopper",
  project,
  user_id: 12_345_678,
  username: "grace.hopper",
};
const onPipeline = { pipeline_id: 1_234_567_890, project, ref: branch };
const onJob = {
  job_id: 12_345_678_901,
  name: "deploy to staging",
  project,
  ref: branch,
};
const sha = "a".repeat(40);
const commit = {
  actions: [
    {
      action: "update" as const,
      content: title,
      file_path: "src/engine/start.ts",
    },
  ],
  branch,
  message: title,
  project,
};

interface As {
  readonly account?: string;
}
const LINES = {
  "make a project in a group": async (as: As) =>
    await lineOf(contracts.describeCreateInGroup, {
      ...as,
      description: title,
      group: "company/platform",
      name: "Engine A",
      path: "engine-a",
      readme: true,
    }),
  "archive a project": async (as: As) =>
    await lineOf(contracts.describeArchiveProjectAny, { ...as, project }),
  "bring a project back": async (as: As) =>
    await lineOf(contracts.describeUnarchiveProject, { ...as, project }),
  "change a project's address": async (as: As) =>
    await lineOf(contracts.describeChangeAddress, {
      ...as,
      path: "engine-b",
      project,
    }),
  "change how a project merges": async (as: As) =>
    await lineOf(contracts.describeChangeMerging, {
      ...as,
      only_allow_merge_if_pipeline_succeeds: false,
      project,
      squash_option: "default_on",
      squash_option_now: "default_off",
    }),
  "open and close parts of a project": async (as: As) =>
    await lineOf(contracts.describeChangeFeatures, {
      ...as,
      changes: [
        { feature: "issues", now: "enabled", to: "private" },
        { feature: "wiki", now: "enabled", to: "disabled" },
      ],
      project,
      visibility_now: "public",
    }),
  "delete a project": async (as: As) =>
    await lineOf(contracts.describeDeleteProject, {
      ...as,
      name_now: "engine-a",
      project,
    }),
  "bring a deleted project back": async (as: As) =>
    await lineOf(contracts.describeRestoreProject, {
      ...as,
      project: `${project}-deletion_scheduled-81234567`,
    }),
  "rename a project": async (as: As) =>
    await lineOf(contracts.describeEditProjectAny, {
      ...as,
      name: title,
      name_now: "engine-a",
      project,
    }),
  "protect branches": async (as: As) =>
    await lineOf(contracts.describeProtectBranchAny, {
      ...as,
      allow_force_push: false,
      covers_default: false,
      merge: "developers",
      name: "release/*",
      other_rules: [],
      project,
      push: "nobody",
    }),
  "change who may push": async (as: As) =>
    await lineOf(contracts.describeChangeRule, {
      ...as,
      ...onRule,
      allow_force_push: false,
      merge: "developers",
      push: "nobody",
    }),
  "unprotect a branch": async (as: As) =>
    await lineOf(contracts.describeUnprotectBranch, { ...as, ...onRule }),
  "unprotect a pattern": async (as: As) =>
    await lineOf(contracts.describeUnprotectBranch, {
      ...as,
      ...onRule,
      name: "m*",
      other_rules: [
        {
          allow_force_push: false,
          lets_in_others: false,
          merge: "maintainers",
          name: "main",
          of_group: false,
          push: "nobody",
        },
      ],
    }),
  "invite somebody": async (as: As) =>
    await lineOf(contracts.describeCreateInvitation, {
      ...as,
      email: "grace.hopper@example.com",
      expires_at: "2099-01-31",
      project,
      role: "developer",
    }),
  "invite a maintainer": async (as: As) =>
    await lineOf(contracts.describeCreateInvitation, {
      ...as,
      email: "ada@example.com",
      expires_at: null,
      project,
      role: "maintainer",
    }),
  "let in who asked": async (as: As) =>
    await lineOf(contracts.describeApproveRequest, {
      ...as,
      ...onMember,
      role: "developer",
    }),
  "add somebody": async (as: As) =>
    await lineOf(contracts.describeAddMember, {
      ...as,
      ...onMember,
      expires_at: "2099-01-31",
      role: "maintainer",
    }),
  "change somebody's role": async (as: As) =>
    await lineOf(contracts.describeChangeMember, {
      ...as,
      ...onMember,
      expires_at: null,
      expires_at_now: null,
      role: "maintainer",
      role_now: "developer",
    }),
  "remove somebody": async (as: As) =>
    await lineOf(contracts.describeRemoveMember, {
      ...as,
      ...onMember,
      role_now: "developer",
      through_groups: "unknown",
      visibility: "internal",
    }),
  approve: async (as: As) =>
    await lineOf(contracts.describeApproveMrAny, { ...as, ...onMr }),
  "cancel a job": async (as: As) =>
    await lineOf(contracts.describeCancelJob, { ...as, ...onJob }),
  "cancel a pipeline": async (as: As) =>
    await lineOf(contracts.describeCancelPipeline, { ...as, ...onPipeline }),
  "change an issue": async (as: As) =>
    await lineOf(contracts.describeEditIssueAny, {
      ...as,
      ...onIssue,
      state: "close",
      title,
    }),
  "close a merge request": async (as: As) =>
    await lineOf(contracts.describeEditMrAny, {
      ...as,
      ...onMr,
      state: "close",
    }),
  commit: async (as: As) =>
    await lineOf(contracts.describeCommitFilesAny, { ...as, ...commit }),
  "commit two files": async (as: As) =>
    await lineOf(contracts.describeCommitFilesAny, {
      ...as,
      ...commit,
      actions: ["start", "stop"].map((name) => ({
        action: "update" as const,
        content: title,
        file_path: `src/engine/${name}.ts`,
      })),
    }),
  "commit to a new branch": async (as: As) =>
    await lineOf(contracts.describeCommitFilesAny, {
      ...as,
      ...commit,
      start_branch: "main",
    }),
  "delete a branch": async (as: As) =>
    await lineOf(contracts.describeDeleteBranch, {
      ...as,
      name: branch,
      project,
    }),
  "make a branch": async (as: As) =>
    await lineOf(contracts.describeCreateBranchAny, {
      ...as,
      name: branch,
      project,
      ref: "main",
    }),
  merge: async (as: As) =>
    await lineOf(contracts.describeMergeMrAny, { ...as, ...merge }),
  "merge a commit after CI": async (as: As) =>
    await lineOf(contracts.describeMergeMrAny, {
      ...as,
      ...merge,
      sha,
      when_pipeline_succeeds: true,
    }),
  "merge and keep the branch": async (as: As) =>
    await lineOf(contracts.describeMergeMrAny, {
      ...as,
      ...merge,
      remove_source_branch: false,
    }),
  "merge squashed": async (as: As) =>
    await lineOf(contracts.describeMergeMrAny, {
      ...as,
      ...merge,
      squash: true,
    }),
  "merge unsquashed": async (as: As) =>
    await lineOf(contracts.describeMergeMrAny, {
      ...as,
      ...merge,
      squash: false,
    }),
  "merge unsquashed after CI": async (as: As) =>
    await lineOf(contracts.describeMergeMrAny, {
      ...as,
      ...merge,
      sha,
      squash: false,
      when_pipeline_succeeds: true,
    }),
  "move to another target": async (as: As) =>
    await lineOf(contracts.describeEditMrAny, {
      ...as,
      ...onMr,
      target_branch: branch,
    }),
  "open a merge request": async (as: As) =>
    await lineOf(contracts.describeCreateMrAny, {
      ...as,
      description: "It starts in half the time now.",
      project,
      reviewers: ["ada"],
      source_branch: branch,
      title,
    }),
  "open an assigned issue": async (as: As) =>
    await lineOf(contracts.describeCreateIssueAny, {
      ...as,
      assignees: ["ada"],
      due_date: "2099-01-31",
      labels: ["bug"],
      project,
      title,
    }),
  "change an issue's people, label and due date": async (as: As) =>
    await lineOf(contracts.describeEditIssueAny, {
      ...as,
      ...onIssue,
      add_labels: ["workflow::done"],
      assignees: ["ada"],
      due_date: "2099-01-31",
    }),
  "mark a draft ready": async (as: As) =>
    await lineOf(contracts.describeEditMrAny, {
      ...as,
      ...onMr,
      title,
      title_now: `Draft: ${title}`,
    }),
  "open an issue": async (as: As) =>
    await lineOf(contracts.describeCreateIssueAny, { ...as, project, title }),
  "play a job": async (as: As) =>
    await lineOf(contracts.describePlayJob, { ...as, ...onJob }),
  "retry a pipeline": async (as: As) =>
    await lineOf(contracts.describeRetryPipeline, { ...as, ...onPipeline }),
  "set a variable": async (as: As) =>
    await lineOf(contracts.describeSetVariable, {
      ...as,
      key: "ENGINE_VERSION",
      project,
      replaces: false,
      value: "2027.01.31",
    }),
  "start a pipeline": async (as: As) =>
    await lineOf(contracts.describeRunPipeline, {
      ...as,
      project,
      ref: branch,
    }),
} satisfies Readonly<Record<string, (as: As) => Promise<string>>>;
const ACCOUNTS: readonly As[] = [{ account: "company" }, {}];
/** Words of the short lines, one of which each of them has. */
const IN_CAPITALS =
  /\b(?:MAY|DELETES|KEEPS|ENDS|PAID|SQUASH|HALTS|FORK|NOT CONFIDENTIAL|FOR EVERY|DEVELOPERS|LOSES|ANY APPROVAL|LINK LETS|RESETS|READS|LETS OTHERS)\b/u;

for (const [what, lineFor] of Object.entries(LINES)) {
  for (const as of ACCOUNTS) {
    test(`to ${what} is said in small letters, as ${as.account ?? "the default"}`, async () => {
      const line = await lineFor(as);
      assert.doesNotMatch(line, /^This will be refused/u);
      assert.doesNotMatch(line, IN_CAPITALS);
    });
  }
}

test("a merge, an approval, a retried and a started pipeline say all they set off", async () => {
  const [approved, merged, retried, started] = await Promise.all([
    LINES.approve({}),
    LINES.merge({}),
    LINES["retry a pipeline"]({}),
    LINES["start a pipeline"]({}),
  ]);
  for (const line of [approved, merged, retried, started]) {
    assert.match(line, /merge/iu);
    assert.match(line, /deploy, (?:use )?paid CI/iu);
  }
  for (const line of [merged, started]) {
    assert.match(line, /stop (?:older pipelines|old CI|CI)/iu);
  }
  assert.match(merged, /May squash, move\/cancel\/merge MRs/u);
  for (const line of [approved, merged]) {
    assert.match(line, /tells followers/iu);
  }
  assert.match(merged, /Tells followers, MRs\. /u);
});
