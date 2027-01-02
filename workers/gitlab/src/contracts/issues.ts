/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Issues: find and read them. Opening, changing, closing and commenting are in issue-changes.ts.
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
  optional,
  paging,
  ProjectId,
  User,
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

export const listIssues = defineFunction({
  title: "List issues",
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
  title: "Read an issue",
  description: "Reads one GitLab issue.",
  error: Failure,
  id: "gitlab::issue::view",
  input: Schema.Struct(issue),
  output: Issue,
  readOnly: true,
});

export const listIssueNotes = defineFunction({
  title: "Read an issue's comments",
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
