/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Issues: find, read, open, change, close and comment on them.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  dateOrder,
  Failure,
  GroupId,
  Iid,
  Labels,
  maybe,
  Milestone,
  Note,
  NumericId,
  optional,
  paging,
  ProjectId,
  User,
  UserIds,
  NextPage,
} from "./shapes.ts";

export const Issue = Schema.Struct({
  assignees: Schema.Array(User),
  author: User,
  closed_at: maybe(Schema.String),
  confidential: Schema.Boolean,
  created_at: Schema.String,
  description: Schema.NullOr(Schema.String),
  due_date: maybe(Schema.String),
  id: Schema.Int,
  iid: Schema.Int.annotate({ description: "Its number in its project: #iid." }),
  labels: Schema.Array(Schema.String),
  milestone: maybe(Milestone),
  project_id: Schema.Int,
  state: Schema.String.annotate({ description: "opened or closed." }),
  title: Schema.String,
  updated_at: Schema.String,
  user_notes_count: Schema.Int,
  web_url: Schema.String,
});
export type Issue = typeof Issue.Type;

const issue = { account, iid: Iid, project: ProjectId };
const DueDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));

export const listIssues = defineFunction({
  description:
    "Lists GitLab issues: of one project or group, or across GitLab those the account opened or is assigned. Newest first by default.",
  error: Failure,
  id: "gitlab::issue::list",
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
    milestone: optional(
      Schema.NonEmptyString,
      "Only those in this milestone, by title."
    ),
    project: optional(ProjectId, "Only this project's."),
    scope: optional(
      Schema.Literals(["created_by_me", "assigned_to_me", "all"]),
      "Without project or group: whose. assigned_to_me unless given, or all when assignee or author is."
    ),
    search: optional(
      Schema.NonEmptyString,
      "Words in the title or description."
    ),
    state: optional(
      Schema.Literals(["opened", "closed", "all"]),
      "opened unless given."
    ),
    ...dateOrder,
    ...paging,
  }),
  output: Schema.Struct({
    issues: Schema.Array(Issue),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const viewIssue = defineFunction({
  description: "Reads one GitLab issue.",
  error: Failure,
  id: "gitlab::issue::view",
  input: Schema.Struct(issue),
  output: Issue,
  readOnly: true,
});

export const listIssueNotes = defineFunction({
  description:
    "Reads a GitLab issue's comments and system notes, oldest first by default.",
  error: Failure,
  id: "gitlab::issue::notes",
  input: Schema.Struct({
    ...issue,
    ...paging,
    activity_filter: optional(
      Schema.Literals(["only_comments", "only_activity"]),
      "Choose comments or system notes. Leave out for both."
    ),
    sort: optional(
      Schema.Literals(["asc", "desc"]),
      "Order by creation time, oldest first (asc, the default) or newest first (desc)."
    ),
  }),
  output: Schema.Struct({
    notes: Schema.Array(Note),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

const assignees = optional(
  UserIds,
  "The user ids to assign; replaces the ones it has."
);

export const createIssue = defineFunction({
  description: "Opens a GitLab issue in a project.",
  error: Failure,
  id: "gitlab::issue::create",
  input: Schema.Struct({
    account,
    assignee_ids: assignees,
    confidential: optional(Schema.Boolean, "Only project members may see it."),
    description: optional(Schema.String, "The description, Markdown."),
    due_date: optional(DueDate, "When it is due, as YYYY-MM-DD."),
    labels: optional(Labels, "Labels to put on it."),
    milestone_id: optional(NumericId, "The milestone to put it in."),
    project: ProjectId,
    title: Schema.NonEmptyString,
  }),
  output: Issue,
});

export const editIssue = defineFunction({
  description:
    "Changes a GitLab issue: its title, description, labels, assignees, due date or milestone; closes or reopens it. Fields left out stay as they are.",
  error: Failure,
  id: "gitlab::issue::edit",
  input: Schema.Struct({
    ...issue,
    add_labels: optional(Labels, "Labels to add."),
    assignee_ids: assignees,
    confidential: optional(Schema.Boolean, "Only project members may see it."),
    description: optional(Schema.String, "The new description, Markdown."),
    due_date: optional(
      Schema.NullOr(DueDate),
      "When it is due, as YYYY-MM-DD; null clears it."
    ),
    milestone_id: optional(
      Schema.NullOr(NumericId),
      "The milestone; null takes it out."
    ),
    remove_labels: optional(Labels, "Labels to take off."),
    state: optional(
      Schema.Literals(["close", "reopen"]),
      "Close or reopen it."
    ),
    title: optional(Schema.NonEmptyString, "The new title."),
  }),
  output: Issue,
});

export const closeIssue = defineFunction({
  description: "Closes a GitLab issue, with a comment first if one is given.",
  error: Failure,
  id: "gitlab::issue::close",
  input: Schema.Struct({
    ...issue,
    comment: optional(Schema.NonEmptyString, "Why it is closed, Markdown."),
  }),
  output: Issue,
});

export const commentIssue = defineFunction({
  description: "Comments on a GitLab issue as the account.",
  error: Failure,
  id: "gitlab::issue::comment",
  input: Schema.Struct({
    ...issue,
    body: Schema.NonEmptyString.annotate({
      description: "The comment, Markdown.",
    }),
  }),
  output: Note,
});
