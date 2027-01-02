// Every field a call sends changes the line the person reads: each asking contract, field by field. A
// field added to one without a place in its line, or without a value here, fails. The writes of
// gitlab::api's table are held to the same in api-table.test.ts.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { lineOf } from "./change.ts";

const Properties = Schema.Struct({
  properties: Schema.Record(Schema.String, Schema.Json),
});
/** The fields an input takes, from the schema an agent reads. */
const fieldsOf = (input: Schema.Top) =>
  Object.keys(
    Schema.decodeUnknownSync(Properties)(
      Schema.toJsonSchemaDocument(input).schema
    ).properties
  );

interface Held {
  readonly id: string;
  readonly named: readonly string[];
  readonly run: () => Promise<void>;
  readonly takes: readonly string[];
}

/** A call, and for each field a change of it: to what, and beside what the field needs. */
const held = <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  base: NoInfer<I>,
  fields: Readonly<
    Record<keyof I, readonly [to: Partial<I>, beside?: Partial<I>]>
  >
): Held => ({
  id: contract.id,
  named: Object.keys(fields),
  run: async () => {
    const each = Object.entries<readonly [Partial<I>, Partial<I>?]>(fields);
    await Promise.all(
      each.map(async ([field, [to, beside]]) => {
        assert.ok(Object.hasOwn(to, field));
        const without = await lineOf(describe, { ...base, ...beside });
        const line = await lineOf(describe, { ...base, ...beside, ...to });
        for (const one of [without, line]) {
          assert.doesNotMatch(one, /^This will be refused/u, field);
        }
        assert.notEqual(line, without, `${field} changes nothing: ${line}`);
      })
    );
  },
  takes: fieldsOf(contract.input),
});

const at = { project: "team/engine" };
const to = {
  account: [{ account: "company" }],
  project: [{ project: "team/other" }],
} as const;
const onMember = { ...at, name_now: "Ada", user_id: 7, username: "ada" };
const onRule = {
  ...at,
  covers_default: false,
  name: "next",
  other_rules: [],
} as const;
const toRule = {
  ...to,
  covers_default: [{ covers_default: true }],
  name: [{ name: "next/*" }],
  other_rules: [
    {
      other_rules: [
        {
          allow_force_push: true,
          lets_in_others: false,
          merge: "developers",
          name: "n*",
          of_group: true,
          push: "developers",
        },
      ],
    },
  ],
} as const;
const wasRule = {
  allow_force_push_now: false,
  merge_now: "maintainers",
  push_now: "nobody",
} as const;
const toWas = {
  allow_force_push_now: [{ allow_force_push_now: true }],
  merge_now: [{ merge_now: "nobody" }],
  push_now: [{ push_now: "administrators" }],
} as const;
const toMember = {
  ...to,
  name_now: [{ name_now: "Grace" }],
  user_id: [{ user_id: 8 }],
  username: [{ username: "grace" }],
} as const;
const onIssue = { ...at, iid: 3, title_now: "Broken" };
const toIssue = {
  ...to,
  iid: [{ iid: 4 }],
  title_now: [{ title_now: "Else" }],
} as const;
const onPipeline = { ...at, pipeline_id: 900, ref: "main" };
const toPipeline = {
  ...to,
  pipeline_id: [{ pipeline_id: 901 }],
  ref: [{ ref: "next" }],
} as const;
const onJob = { ...at, job_id: 5, name: "test", ref: "main" };
const toJob = {
  ...to,
  job_id: [{ job_id: 6 }],
  name: [{ name: "deploy" }],
  ref: [{ ref: "next" }],
} as const;
const sha = "a".repeat(40);
const update = {
  action: "update",
  content: "one",
  file_path: "a.txt",
} as const;

const onLine = { line: 2, path: "a.ts" } as const;
const lineComment = {
  body: "Why?",
  on: { head_sha: sha, new_line: 18, path: "src/a.ts" },
};
const onComment = {
  ...at,
  comment_id: 7,
  iid: 3,
  kind: "issue",
  title_now: "Broken",
  was: "Then",
} as const;
const toComment = {
  ...toIssue,
  comment_id: [{ comment_id: 8 }],
  kind: [{ kind: "merge_request" }],
  was: [{ was: "Other" }],
} as const;

const HELD: readonly Held[] = [
  held(
    contracts.createIssueAny,
    contracts.describeCreateIssueAny,
    { ...at, title: "Broken" },
    {
      ...to,
      assignees: [{ assignees: [] }],
      confidential: [{ confidential: true }],
      description: [{ description: "x" }],
      due_date: [{ due_date: "2099-12-31" }],
      labels: [{ labels: [] }],
      milestone: [{ milestone: "Q3" }],
      title: [{ title: "Else" }],
    }
  ),
  held(
    contracts.editIssueAny,
    contracts.describeEditIssueAny,
    { ...onIssue, state: "close" },
    {
      ...toIssue,
      add_assignees: [{ add_assignees: ["ada"] }],
      remove_assignees: [{ remove_assignees: ["ada"] }],
      was: [{ was: "x" }, { description: "y" }],
      add_labels: [{ add_labels: ["bug"] }],
      assignees: [{ assignees: [] }],
      confidential: [{ confidential: false }],
      description: [{ description: "" }],
      due_date: [{ due_date: null }],
      milestone: [{ milestone: null }],
      remove_labels: [{ remove_labels: ["bug"] }],
      state: [{ state: "reopen" }],
      title: [{ title: "Else" }],
    }
  ),
  held(contracts.closeIssueAny, contracts.describeCloseIssueAny, onIssue, {
    ...toIssue,
    comment: [{ comment: "x" }],
  }),
  held(
    contracts.commentIssueAny,
    contracts.describeCommentIssueAny,
    { ...onIssue, body: "x" },
    { ...toIssue, body: [{ body: "y" }] }
  ),
  held(
    contracts.createMrAny,
    contracts.describeCreateMrAny,
    { ...at, source_branch: "fix", title: "Fix" },
    {
      ...to,
      assignees: [{ assignees: ["ada"] }],
      description: [{ description: "x" }],
      labels: [{ labels: ["bug"] }],
      remove_source_branch: [{ remove_source_branch: true }],
      reviewers: [{ reviewers: ["ada"] }],
      source_branch: [{ source_branch: "fix-2" }],
      squash: [{ squash: false }],
      target_branch: [{ target_branch: "main" }],
      title: [{ title: "Else" }],
    }
  ),
  held(
    contracts.editMrAny,
    contracts.describeEditMrAny,
    { ...onIssue, state: "close" },
    {
      ...toIssue,
      add_assignees: [{ add_assignees: ["ada"] }],
      add_reviewers: [{ add_reviewers: ["ada"] }],
      draft: [{ draft: true }],
      milestone: [{ milestone: "Q3" }],
      remove_assignees: [{ remove_assignees: ["ada"] }],
      remove_reviewers: [{ remove_reviewers: ["ada"] }],
      was: [{ was: "x" }, { description: "y" }],
      add_labels: [{ add_labels: ["bug"] }],
      assignees: [{ assignees: [] }],
      description: [{ description: "" }],
      remove_labels: [{ remove_labels: ["bug"] }],
      reviewers: [{ reviewers: [] }],
      state: [{ state: "reopen" }],
      target_branch: [{ target_branch: "next" }],
      title: [{ title: "Else" }],
    }
  ),
  held(
    contracts.mergeMrAny,
    contracts.describeMergeMrAny,
    { ...onIssue, checks: "passed", into: "main", remove_source_branch: true },
    {
      ...toIssue,
      checks: [{ checks: "2 failed" }],
      ci_off: [{ ci_off: true }],
      deploys_to: [{ deploys_to: ["production"] }],
      into: [{ into: "next" }],
      may_rebase: [{ may_rebase: true }],
      merge_commit_message: [{ merge_commit_message: "x" }],
      remove_source_branch: [{ remove_source_branch: false }],
      sha: [{ sha }],
      squash: [{ squash: false }],
      when_pipeline_succeeds: [{ when_pipeline_succeeds: true }],
      without_agent_credits: [{ without_agent_credits: true }],
    }
  ),
  held(contracts.approveMrAny, contracts.describeApproveMrAny, onIssue, {
    ...toIssue,
    revoke: [{ revoke: true }],
    sha: [{ sha }],
  }),
  held(
    contracts.commentMrAny,
    contracts.describeCommentMrAny,
    { ...onIssue, body: "x" },
    {
      ...toIssue,
      body: [{ body: "y" }],
      line: [{ line: 3 }, onLine],
      old_line: [{ old_line: 1 }, onLine],
      old_path: [{ old_path: "b.ts" }, onLine],
      on: [{ on: lineComment.on }],
      path: [{ path: "c.ts" }, onLine],
      sha: [{ sha }, onLine],
      version: [{ version: 3 }, { ...onLine, sha }],
    }
  ),
  held(
    contracts.replyMrAny,
    contracts.describeReplyMrAny,
    {
      ...onIssue,
      body: "x",
      discussion_id: "6a9c1750b37d",
      thread_author: "ada",
      thread_starts_with: "Why",
    },
    {
      ...toIssue,
      body: [{ body: "y" }],
      discussion_id: [{ discussion_id: "7a9c1750b37d" }],
      resolve: [{ resolve: false }],
      thread_author: [{ thread_author: "eve" }],
      thread_starts_with: [{ thread_starts_with: "How" }],
    }
  ),
  held(
    contracts.runPipeline,
    contracts.describeRunPipeline,
    { ...at, ref: "main" },
    {
      ...to,
      ref: [{ ref: "next" }],
      variables: [{ variables: { A: "1" } }],
    }
  ),
  held(
    contracts.retryPipeline,
    contracts.describeRetryPipeline,
    onPipeline,
    toPipeline
  ),
  held(
    contracts.cancelPipeline,
    contracts.describeCancelPipeline,
    onPipeline,
    toPipeline
  ),
  held(contracts.retryJob, contracts.describeRetryJob, onJob, toJob),
  held(contracts.cancelJob, contracts.describeCancelJob, onJob, toJob),
  held(contracts.playJob, contracts.describePlayJob, onJob, {
    ...toJob,
    variables: [{ variables: { A: "1" } }],
  }),
  held(
    contracts.createUpload,
    contracts.describeCreateUpload,
    {
      ...at,
      base64: "iVBORw==",
      can_open: "whoever_sees_the_project",
      content_type: "image/png",
      filename: "a.png",
    },
    {
      ...to,
      base64: [{ base64: "iVBORwAA" }],
      can_open: [{ can_open: "anyone_with_its_address" }],
      content_type: [{ content_type: "image/gif" }],
      filename: [{ filename: "b.png" }],
    }
  ),
  held(
    contracts.commitFilesAny,
    contracts.describeCommitFilesAny,
    { ...at, actions: [update], branch: "main", message: "Fix" },
    {
      ...to,
      actions: [{ actions: [{ ...update, content: "two" }] }],
      branch: [{ branch: "next" }],
      message: [{ message: "Else" }],
      start_branch: [{ start_branch: "next" }],
    }
  ),
  held(
    contracts.createBranchAny,
    contracts.describeCreateBranchAny,
    { ...at, name: "fix", ref: "main" },
    { ...to, name: [{ name: "fix-2" }], ref: [{ ref: "next" }] }
  ),
  held(
    contracts.deleteBranch,
    contracts.describeDeleteBranch,
    { ...at, name: "fix" },
    { ...to, name: [{ name: "fix-2" }] }
  ),
  held(
    contracts.setVariable,
    contracts.describeSetVariable,
    { ...at, key: "A", replaces: true, value: "1" },
    {
      ...to,
      description: [{ description: "x" }],
      environment_scope: [{ environment_scope: "review" }],
      key: [{ key: "B" }],
      masked: [{ masked: false }],
      protected: [{ protected: false }],
      raw: [{ raw: false }],
      replaces: [{ replaces: false }],
      value: [{ value: "2" }],
      variable_type: [{ variable_type: "env_var" }],
    }
  ),
  held(
    contracts.deleteVariable,
    contracts.describeDeleteVariable,
    { ...at, key: "A" },
    {
      ...to,
      environment_scope: [{ environment_scope: "review" }],
      key: [{ key: "B" }],
    }
  ),
  held(
    contracts.api,
    contracts.describeApi,
    {
      method: "DELETE",
      now: { milestone: "Q3" },
      path: "/api/v4/projects/team%2Fengine/milestones/7",
    },
    {
      account: [{ account: "company" }],
      body: [
        { body: { description: "y" } },
        { body: { description: "x" }, method: "PUT" },
      ],
      // The same path to be changed needs something to change it to.
      method: [{ body: { description: "x" }, method: "PUT" }],
      now: [{ now: { milestone: "Q4" } }],
      path: [{ path: "/api/v4/projects/team%2Fengine/milestones/8" }],
    }
  ),
  held(
    contracts.stopAutoMergeAny,
    contracts.describeStopAutoMergeAny,
    { ...at, iid: 12, title_now: "Fix" },
    toIssue
  ),
  held(
    contracts.rebaseMrAny,
    contracts.describeRebaseMrAny,
    { ...at, iid: 12, sha, title_now: "Fix" },
    { ...toIssue, sha: [{ sha: "b".repeat(40) }] }
  ),
  held(
    contracts.reviewMrAny,
    contracts.describeReviewMrAny,
    { ...at, body: "Fine", iid: 12, title_now: "Fix" },
    {
      ...toIssue,
      approve: [{ approve: true, sha }],
      body: [{ body: "Else" }],
      comments: [{ comments: [lineComment] }],
      sha: [
        { approve: true, sha: "b".repeat(40) },
        { approve: true, sha },
      ],
    }
  ),
  held(
    contracts.editCommentAny,
    contracts.describeEditCommentAny,
    { ...onComment, body: "Now" },
    { ...toComment, body: [{ body: "Else" }] }
  ),
  held(
    contracts.deleteComment,
    contracts.describeDeleteComment,
    onComment,
    toComment
  ),
  held(
    contracts.addMember,
    contracts.describeAddMember,
    { ...onMember, expires_at: null, role: "reporter" },
    {
      ...toMember,
      expires_at: [{ expires_at: "2099-12-31" }],
      role: [{ role: "owner" }],
    }
  ),
  held(
    contracts.changeMember,
    contracts.describeChangeMember,
    {
      ...onMember,
      expires_at: null,
      expires_at_now: null,
      role: "reporter",
      role_now: "guest",
    },
    {
      ...toMember,
      expires_at: [{ expires_at: "2099-12-31" }],
      expires_at_now: [{ expires_at_now: "2099-12-31" }],
      role: [{ role: "owner" }],
      role_now: [{ role_now: "developer" }],
    }
  ),
  held(
    contracts.removeMember,
    contracts.describeRemoveMember,
    {
      ...onMember,
      role_now: "guest",
      through_groups: "none",
      visibility: "private",
    },
    {
      ...toMember,
      awaiting: [{ awaiting: true }],
      role_now: [{ role_now: "developer" }],
      through_groups: [{ through_groups: "unknown" }],
      visibility: [{ visibility: "public" }],
    }
  ),
  held(
    contracts.createInvitation,
    contracts.describeCreateInvitation,
    { ...at, email: "ada@example.com", expires_at: null, role: "guest" },
    {
      ...to,
      email: [{ email: "grace@example.com" }],
      expires_at: [{ expires_at: "2099-12-31" }],
      role: [{ role: "owner" }],
    }
  ),
  held(
    contracts.deleteInvitation,
    contracts.describeDeleteInvitation,
    { ...at, email: "ada@example.com", role_now: "guest" },
    {
      ...to,
      email: [{ email: "grace@example.com" }],
      role_now: [{ role_now: "owner" }],
    }
  ),
  held(
    contracts.approveRequest,
    contracts.describeApproveRequest,
    { ...onMember, role: "guest" },
    { ...toMember, role: [{ role: "owner" }] }
  ),
  held(
    contracts.denyRequest,
    contracts.describeDenyRequest,
    onMember,
    toMember
  ),
  held(
    contracts.protectBranchAny,
    contracts.describeProtectBranchAny,
    {
      ...onRule,
      allow_force_push: false,
      merge: "developers",
      push: "maintainers",
    },
    {
      ...toRule,
      allow_force_push: [{ allow_force_push: true }],
      merge: [{ merge: "nobody" }],
      push: [{ push: "nobody" }],
    }
  ),
  held(
    contracts.changeRule,
    contracts.describeChangeRule,
    {
      ...onRule,
      ...wasRule,
      allow_force_push: false,
      merge: "developers",
      push: "maintainers",
    },
    {
      ...toRule,
      ...toWas,
      allow_force_push: [{ allow_force_push: true }],
      merge: [{ merge: "nobody" }],
      push: [{ push: "developers" }],
    }
  ),
  held(
    contracts.unprotectBranch,
    contracts.describeUnprotectBranch,
    { ...onRule, ...wasRule },
    { ...toRule, ...toWas }
  ),
  held(
    contracts.createInGroup,
    contracts.describeCreateInGroup,
    { group: "team", name: "Engine", path: "engine", readme: false },
    {
      account: [{ account: "company" }],
      description: [{ description: "x" }],
      group: [{ group: "other" }],
      leads_to_now: [{ leads_to_now: "team/moved" }],
      name: [{ name: "Else" }],
      path: [{ path: "else" }],
      readme: [{ readme: true }],
    }
  ),
  held(
    contracts.archiveProjectAny,
    contracts.describeArchiveProjectAny,
    at,
    to
  ),
  held(contracts.unarchiveProject, contracts.describeUnarchiveProject, at, to),
  held(
    contracts.changeAddress,
    contracts.describeChangeAddress,
    { ...at, path: "engine-2027" },
    {
      ...to,
      leads_to_now: [{ leads_to_now: "team/moved" }],
      path: [{ path: "else" }],
    }
  ),
  held(
    contracts.changeFeatures,
    contracts.describeChangeFeatures,
    {
      ...at,
      changes: [{ feature: "wiki", now: "disabled", to: "enabled" }],
      visibility_now: "public",
    },
    {
      ...to,
      changes: [
        { changes: [{ feature: "wiki", now: "disabled", to: "private" }] },
      ],
      visibility_now: [{ visibility_now: "internal" }],
    }
  ),
  held(
    contracts.changeMerging,
    contracts.describeChangeMerging,
    { ...at, remove_source_branch_after_merge: true },
    {
      ...to,
      allow_merge_on_skipped_pipeline: [
        { allow_merge_on_skipped_pipeline: true },
      ],
      merge_commit_template: [
        { merge_commit_template: "a", merge_commit_template_now: "b" },
      ],
      merge_commit_template_now: [
        { merge_commit_template: "a", merge_commit_template_now: "c" },
        { merge_commit_template: "a", merge_commit_template_now: "b" },
      ],
      merge_method: [{ merge_method: "ff", merge_method_now: "merge" }],
      merge_method_now: [
        { merge_method: "ff", merge_method_now: "rebase_merge" },
        { merge_method: "ff", merge_method_now: "merge" },
      ],
      only_allow_merge_if_all_discussions_are_resolved: [
        { only_allow_merge_if_all_discussions_are_resolved: true },
      ],
      only_allow_merge_if_pipeline_succeeds: [
        { only_allow_merge_if_pipeline_succeeds: false },
      ],
      remove_source_branch_after_merge: [
        { remove_source_branch_after_merge: false },
      ],
      squash_commit_template: [
        { squash_commit_template: "a", squash_commit_template_now: "" },
      ],
      squash_commit_template_now: [
        { squash_commit_template: "a", squash_commit_template_now: "c" },
        { squash_commit_template: "a", squash_commit_template_now: "" },
      ],
      squash_option: [{ squash_option: "always", squash_option_now: "never" }],
      squash_option_now: [
        { squash_option: "always", squash_option_now: "default_on" },
        { squash_option: "always", squash_option_now: "never" },
      ],
    }
  ),
  held(
    contracts.deleteProject,
    contracts.describeDeleteProject,
    { ...at, name_now: "Engine" },
    { ...to, name_now: [{ name_now: "Else" }] }
  ),
  held(contracts.restoreProject, contracts.describeRestoreProject, at, to),
  held(
    contracts.editProjectAny,
    contracts.describeEditProjectAny,
    {
      ...at,
      name: "Else",
      name_now: "Engine",
      topics: ["go"],
      topics_now: ["go", "old"],
    },
    {
      ...to,
      description: [{ description: "" }],
      name: [{ name: "Other" }],
      name_now: [{ name_now: "Motor" }],
      new_topics: [{ new_topics: ["new"] }, { topics: ["go", "new"] }],
      topics: [{ topics: [] }],
      topics_now: [{ topics_now: ["go"] }],
    }
  ),
];

for (const one of HELD) {
  test(`every field of ${one.id} changes its line`, async () => {
    assert.deepEqual(one.named.toSorted(), one.takes.toSorted());
    await one.run();
  });
}

const Asking = Schema.Struct({
  // The person's own click on a page asks nobody (items-click.test.ts).
  calledBy: Schema.optionalKey(Schema.Undefined),
  id: Schema.String,
  onBehalf: Schema.Literal("sends"),
  refuses: Schema.optionalKey(Schema.Undefined),
});
test("no function that asks is left out", () => {
  assert.deepEqual(
    HELD.map(({ id }) => id).toSorted(),
    Object.values(contracts)
      .filter(Schema.is(Asking))
      .map(({ id }) => id)
      .toSorted()
  );
});

type Actions = typeof contracts.commitFilesAny.input.Type.actions;
const PER_ACTION = {
  action: [[update], [{ ...update, action: "create" }]],
  base64: [
    [{ ...update, content: "AAEC" }],
    [{ ...update, base64: true, content: "AAEC" }],
  ],
  content: [
    [{ action: "move", file_path: "b", previous_path: "a" }],
    [{ action: "move", content: "x", file_path: "b", previous_path: "a" }],
  ],
  executable: [
    [{ action: "chmod", executable: true, file_path: "a" }],
    [{ action: "chmod", executable: false, file_path: "a" }],
  ],
  file_path: [[update], [{ ...update, file_path: "b.txt" }]],
  previous_path: [
    [{ action: "move", file_path: "b", previous_path: "a" }],
    [{ action: "move", file_path: "b", previous_path: "c" }],
  ],
} satisfies Record<string, readonly [Actions, Actions]>;
test("every field of a file in a commit changes its line", async () => {
  const Items = Schema.Struct({
    properties: Schema.Struct({
      actions: Schema.Struct({ items: Properties }),
    }),
  });
  const { schema } = Schema.toJsonSchemaDocument(
    contracts.commitFilesAny.input
  );
  assert.deepEqual(
    Object.keys(PER_ACTION).toSorted(),
    Object.keys(
      Schema.decodeUnknownSync(Items)(schema).properties.actions.items
        .properties
    ).toSorted()
  );
  await Promise.all(
    Object.entries(PER_ACTION).map(async ([field, pair]) => {
      const [one, other] = await Promise.all(
        pair.map(
          async (actions) =>
            await lineOf(contracts.describeCommitFilesAny, {
              ...at,
              actions,
              branch: "main",
              message: "Fix",
            })
        )
      );
      assert.doesNotMatch(`${one}\n${other}`, /^This will be refused/mu, field);
      assert.notEqual(one, other, field);
    })
  );
});
