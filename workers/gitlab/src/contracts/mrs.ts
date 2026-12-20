/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Merge requests: find, read, review, change and merge them.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { PipelineSummary } from "./ci.ts";
import {
  account,
  Commit,
  dateOrder,
  Diff,
  Failure,
  FilePath,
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
  UserIds,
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
  description:
    "Reads one GitLab merge request: its state, whether it can be merged, its latest pipeline and who approved it.",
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
    head_pipeline: Schema.NullOr(PipelineSummary),
  }),
  readOnly: true,
});

export const diffMr = defineFunction({
  description:
    "Reads a GitLab merge request's changes, one unified diff per file, a page of files at a time.",
  error: Failure,
  id: "gitlab::mr::diff",
  input: Schema.Struct({ ...mr, ...paging }),
  output: Schema.Struct({
    diffs: Schema.Array(Diff),
    next_page: Schema.optionalKey(NextPage),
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

const assignees = optional(
  UserIds,
  "The user ids to assign; replaces the ones it has."
);
const reviewers = optional(
  UserIds,
  "The user ids to ask for review; replaces the ones it has."
);
const description = optional(Schema.String, "The description, Markdown.");

export const createMr = defineFunction({
  description:
    "Opens a GitLab merge request from one branch into another. Start the title with 'Draft:' for a draft.",
  error: Failure,
  id: "gitlab::mr::create",
  input: Schema.Struct({
    account,
    assignee_ids: assignees,
    description,
    labels: optional(Labels, "Labels to put on it."),
    project: ProjectId,
    remove_source_branch: optional(
      Schema.Boolean,
      "Delete the branch once merged."
    ),
    reviewer_ids: reviewers,
    source_branch: Ref,
    squash: optional(Schema.Boolean, "Squash its commits when it is merged."),
    target_branch: optional(Ref, "The project's default branch unless given."),
    title: Schema.NonEmptyString,
  }),
  output: MergeRequest,
});

export const editMr = defineFunction({
  description:
    "Changes a GitLab merge request: its title, description, target, labels, assignees or reviewers; closes or reopens it. Fields left out stay as they are.",
  error: Failure,
  id: "gitlab::mr::edit",
  input: Schema.Struct({
    ...mr,
    add_labels: optional(Labels, "Labels to add."),
    assignee_ids: assignees,
    description,
    remove_labels: optional(Labels, "Labels to take off."),
    reviewer_ids: reviewers,
    state: optional(
      Schema.Literals(["close", "reopen"]),
      "Close or reopen it."
    ),
    target_branch: optional(Ref, "The branch to merge into."),
    title: optional(
      Schema.NonEmptyString,
      "The new title; 'Draft:' first makes it a draft."
    ),
  }),
  output: MergeRequest,
});

export const mergeMr = defineFunction({
  description:
    "Merges a GitLab merge request now, or once its pipeline succeeds with when_pipeline_succeeds.",
  error: Failure,
  id: "gitlab::mr::merge",
  input: Schema.Struct({
    ...mr,
    merge_commit_message: optional(
      Schema.NonEmptyString,
      "The merge commit's message."
    ),
    remove_source_branch: optional(Schema.Boolean, "Delete the branch after."),
    sha: optional(
      Ref,
      "Merge only if this is still the head commit, so nothing pushed since slips in."
    ),
    squash: optional(Schema.Boolean, "Squash its commits into one."),
    when_pipeline_succeeds: optional(
      Schema.Boolean,
      "Set it to merge by itself once the pipeline passes."
    ),
  }),
  output: MergeRequest,
});

export const approveMr = defineFunction({
  description:
    "Approves a GitLab merge request as the account, or takes the approval back.",
  error: Failure,
  id: "gitlab::mr::approve",
  input: Schema.Struct({
    ...mr,
    revoke: optional(Schema.Boolean, "Take back the account's approval."),
    sha: optional(Ref, "Approve only if this is still the head commit."),
  }),
  output: Schema.Struct({ approved: Schema.Boolean }),
});

export const commentMr = defineFunction({
  description:
    "Comments on a GitLab merge request as the account. With path and a line, the comment sits on that line of the diff and starts a thread: line for an added line, old_line for a removed one, both for an unchanged one.",
  error: Failure,
  id: "gitlab::mr::comment",
  input: Schema.Struct({
    ...mr,
    body: Schema.NonEmptyString.annotate({
      description: "The comment, Markdown.",
    }),
    line: optional(Iid, "The line in the new version of the file."),
    old_line: optional(Iid, "The line in the old version of the file."),
    old_path: optional(
      FilePath,
      "For a renamed file: its path before; path unless given."
    ),
    path: optional(FilePath, "The file the comment is on, as it is now."),
  }).check(
    Schema.makeFilter(({ line, old_line, old_path, path }) =>
      (path === undefined) === (line === undefined && old_line === undefined) &&
      (old_path === undefined || path !== undefined)
        ? true
        : "give path with line, old_line or both, or none of them"
    )
  ),
  output: Schema.Struct({ discussion_id: Schema.String, note: Note }),
});

export const replyMr = defineFunction({
  description:
    "Answers in a thread of a GitLab merge request, and resolves or reopens the thread.",
  error: Failure,
  id: "gitlab::mr::reply",
  input: Schema.Struct({
    ...mr,
    body: optional(Schema.NonEmptyString, "The answer, Markdown."),
    discussion_id: Schema.String.check(
      Schema.isPattern(/^[0-9a-f]+$/u)
    ).annotate({
      description: "The thread's id, from gitlab::mr::discussions.",
    }),
    resolve: optional(
      Schema.Boolean,
      "true resolves the thread, false reopens it."
    ),
  }).check(
    Schema.makeFilter(({ body, resolve }) =>
      body !== undefined || resolve !== undefined
        ? true
        : "give body, resolve or both"
    )
  ),
  output: Discussion,
});
