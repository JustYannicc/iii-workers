/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Merge requests: find and read them. Opening, changing, merging and reviewing are in mr-changes.ts.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Checks, CHECKS } from "./checks.ts";
import { PipelineSummary } from "./ci.ts";
import {
  account,
  Commit,
  dateOrder,
  Diff,
  Failure,
  GroupId,
  Iid,
  Labels,
  maybe,
  Note,
  optional,
  paging,
  ProjectId,
  Ref,
  User,
  NextPage,
} from "./shapes.ts";

export const MergeRequest = Schema.Struct({
  assignees: Schema.Array(User),
  author: User,
  created_at: Schema.String,
  description: Schema.NullOr(Schema.String),
  detailed_merge_status: Schema.optionalKey(Schema.String).annotate({
    description:
      "Whether it can be merged now, such as mergeable, ci_still_running, not_approved, conflict or draft_status.",
  }),
  draft: Schema.Boolean,
  has_conflicts: Schema.Boolean,
  id: Schema.Int,
  iid: Schema.Int.annotate({ description: "Its number in its project: !iid." }),
  labels: Schema.Array(Schema.String),
  merged_at: maybe(Schema.String),
  project_id: Schema.Int,
  reviewers: Schema.optionalKey(Schema.Array(User)),
  sha: maybe(Schema.String).annotate({ description: "The head commit." }),
  source_branch: Schema.String,
  state: Schema.String.annotate({
    description: "opened, closed, locked or merged.",
  }),
  target_branch: Schema.String,
  title: Schema.String,
  updated_at: Schema.String,
  user_notes_count: Schema.Int,
  web_url: Schema.String,
});
export type MergeRequest = typeof MergeRequest.Type;

export const Discussion = Schema.Struct({
  id: Schema.String,
  individual_note: Schema.Boolean.annotate({
    description: "A single comment rather than a thread.",
  }),
  notes: Schema.Array(Note),
});

const State = Schema.Literals(["opened", "closed", "merged", "locked", "all"]);

const mr = { account, iid: Iid, project: ProjectId };

export const listMrs = defineFunction({
  title: "List merge requests",
  description:
    "Lists GitLab merge requests: of one project or group, or across GitLab those the account opened, is assigned or reviews. Newest first by default.",
  error: Failure,
  id: "gitlab::mr::list",
  input: Schema.Struct({
    account,
    assignee: optional(
      Schema.NonEmptyString,
      "Only those assigned to this username."
    ),
    author: optional(
      Schema.NonEmptyString,
      "Only those opened by this username."
    ),
    group: optional(GroupId, "Only this group's, its subgroups too."),
    labels: optional(Labels, "Only those with every one of these labels."),
    project: optional(ProjectId, "Only this project's."),
    reviewer: optional(
      Schema.NonEmptyString,
      "Only those this username reviews."
    ),
    scope: optional(
      Schema.Literals(["created_by_me", "assigned_to_me", "all"]),
      "Without project or group: whose. assigned_to_me unless given, or all when assignee, author or reviewer is."
    ),
    search: optional(
      Schema.NonEmptyString,
      "Words in the title or description."
    ),
    source_branch: optional(Ref, "Only those from this branch."),
    state: optional(State, "opened unless given."),
    target_branch: optional(Ref, "Only those into this branch."),
    ...dateOrder,
    ...paging,
  }),
  output: Schema.Struct({
    merge_requests: Schema.Array(MergeRequest),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const viewMr = defineFunction({
  title: "Read a merge request",
  description:
    "Reads one GitLab merge request: its state, whether it can be merged, its latest pipeline, what its checks say and who approved it.",
  error: Failure,
  id: "gitlab::mr::view",
  input: Schema.Struct(mr),
  output: Schema.Struct({
    ...MergeRequest.fields,
    approved_by: Schema.Array(User),
    approvals_left: Schema.optionalKey(Schema.Int),
    changes_count: optional(
      Schema.String,
      "Number of changes as text. It can end in + when GitLab caps the count, for example 1000+."
    ),
    checks: optional(
      Checks,
      `What its checks say, to give gitlab::mr::merge as it stands here: ${CHECKS} An older worker leaves it out.`
    ),
    ci_off: optional(
      Schema.Literal(true),
      "CI/CD is off for the project, so a merge starts no pipeline. To give gitlab::mr::merge as it stands here."
    ),
    deploys_to: optional(
      Schema.Array(Schema.String),
      "The environments of the project that are up, production first, those of one folder as one, such as review/*: what a pipeline of a merge may deploy to. To give gitlab::mr::merge as it stands here. Missing where CI/CD is off, and where GitLab does not give them all."
    ),
    head_pipeline: Schema.NullOr(PipelineSummary),
    may_rebase: optional(
      Schema.Boolean,
      "Whether GitLab may rebase its commits onto the target before it merges them, to give gitlab::mr::merge as it stands here. GitLab before 19.4 does not say, so there it is true for every project that merges without a merge commit, or with a semi-linear history. Missing when the project could not be read."
    ),
  }),
  readOnly: true,
});

export const diffMr = defineFunction({
  title: "Read a merge request's changes",
  description:
    "Reads a GitLab merge request's changes, one unified diff per file, a page of files at a time, with sha, the head commit they belong to, and version, which of GitLab's versions of the diff this is. Pass sha to gitlab::mr::approve and ::merge, and both to ::comment.",
  error: Failure,
  id: "gitlab::mr::diff",
  input: Schema.Struct({ ...mr, ...paging }),
  output: Schema.Struct({
    diffs: Schema.Array(Diff),
    next_page: Schema.optionalKey(NextPage),
    sha: optional(
      Schema.String,
      "The head commit these changes belong to. Missing when somebody pushed while they were read, or GitLab did not say: read them again. Pages with different ones are not one diff: start again at page 1."
    ),
    version: optional(
      Schema.Int,
      "Which version of the diff this is; there whenever sha is. One head has several when the target branch changes: pages with different ones are not one diff either."
    ),
  }),
  readOnly: true,
});

const MergeRequestCommit = Schema.Struct({
  ...Commit.fields,
  committed_date: Schema.String.check(Schema.isPattern(/\S/u)).annotate({
    description:
      "When the commit was made, using GitLab's created_at if committed_date is absent or blank.",
  }),
});

export const listMrCommits = defineFunction({
  title: "List a merge request's commits",
  description:
    "Lists a GitLab merge request's commits, newest first, a page at a time.",
  error: Failure,
  id: "gitlab::mr::commits",
  input: Schema.Struct({ ...mr, ...paging }),
  output: Schema.Struct({
    commits: Schema.Array(MergeRequestCommit),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const listMrDiscussions = defineFunction({
  title: "Read a merge request's comments",
  description:
    "Reads a GitLab merge request's comments and review threads, oldest first, with whether each thread is resolved.",
  error: Failure,
  id: "gitlab::mr::discussions",
  input: Schema.Struct({ ...mr, ...paging }),
  output: Schema.Struct({
    discussions: Schema.Array(Discussion),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});
