/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Atlassian account (the default without it), and `site`, the
// Jira site (the account's only one without it). Functions that change nothing are marked
// readOnly; every other one creates, edits, transitions, comments or deletes in a person's name.
import { Site } from "atlassian";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Comment, Transition } from "./contracts/asked.ts";
import {
  account,
  Extra,
  Failure,
  fieldsWanted,
  IssueKey,
  limit,
  NextStart,
  Person,
  ProjectKey,
  READ_AS_WORDS,
  site,
  startAt,
} from "./contracts/shared.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { SiteNotFound } from "atlassian";
export {
  ChangedSince,
  ChoiceNotFound,
  CommentNotAdded,
  CommentNotChanged,
  Failure,
  Formatting,
  IssueNotChanged,
  PartsNotKept,
  Person,
  WouldLoseFormatting,
} from "./contracts/shared.ts";
export {
  addWorklog,
  Comment,
  createComment,
  createIssue,
  deleteComment,
  deleteIssue,
  describeAddWorklog,
  describeCreateComment,
  describeCreateIssue,
  describeDeleteComment,
  describeDeleteIssue,
  describeTransitionIssue,
  describeUpdateComment,
  describeUpdateIssue,
  Transition,
  transitionIssue,
  updateComment,
  updateIssue,
} from "./contracts/asked.ts";
export { downloadAttachment } from "./contracts/attachments.ts";
export { itemsChanged, lookForItemChanges } from "./contracts/items-change.ts";
export { readItem } from "./contracts/items-read.ts";
export { itemChoices, itemSources, listItems } from "./contracts/items.ts";
export { readLinkedItems } from "./contracts/linked.ts";
export {
  IssueChanged,
  issueChanged,
  onAccountRemoved,
} from "./contracts/events.ts";
export {
  exportIssues,
  getReport,
  listNotifications,
  listRules,
  NotOffered,
  redactIssue,
  runRule,
  setBoardColumns,
  setLanguage,
  setRuleEnabled,
  subscribeFilter,
} from "./contracts/routes.ts";
export {
  addOwnGadget,
  AsksFirst,
  copyToOwnDashboard,
  createOwnDashboard,
  createOwnFilter,
  MadeNotPrivate,
  setOwnFilterColumns,
  startWatchingIssue,
  stopWatchingIssue,
  updateOwnDashboard,
  updateOwnFilter,
  updateOwnGadget,
} from "./contracts/own.ts";
export {
  issueEvent,
  IssueState,
  issueWatchStatus,
  lookAtIssues,
  unwatchIssue,
  WatchedIssue,
  watchIssue,
} from "./contracts/watch.ts";
export { listWorklogs, Worklog } from "./contracts/worklogs.ts";
// Each generated function's contract, by name (jira::api::get-issue is apiGetIssue), for callers
// and for the repository's checks. Written by scripts/contracts.ts.
// oxlint-disable-next-line no-barrel-file -- 700 generated names; listing them again here would only repeat the generated file
export * from "./contracts/generated.ts";

/** An issue as a list shows it. */
export const IssueSummary = Schema.Struct({
  assignee: Schema.NullOr(Person),
  created: Schema.NullOr(Schema.String),
  extra: Extra,
  id: Schema.String,
  issue_type: Schema.NullOr(Schema.String),
  key: Schema.String,
  priority: Schema.NullOr(Schema.String),
  project: Schema.NullOr(
    Schema.Struct({ key: Schema.String, name: Schema.String })
  ),
  status: Schema.NullOr(Schema.String),
  status_category: Schema.NullOr(
    Schema.String.annotate({
      description: "new, indeterminate or done: where the status stands.",
    })
  ),
  summary: Schema.String,
  updated: Schema.NullOr(Schema.String),
  url: Schema.String.annotate({ description: "Where a person opens it." }),
});
export type IssueSummary = typeof IssueSummary.Type;

/** An issue read on its own: the list's fields and what it says. */
export const Issue = Schema.Struct({
  ...IssueSummary.fields,
  description: Schema.NullOr(
    Schema.String.annotate({
      description: `The description as plain text; formatting is not kept. ${READ_AS_WORDS}`,
    })
  ),
  due_date: Schema.NullOr(Schema.String),
  labels: Schema.Array(Schema.String),
  parent: Schema.NullOr(Schema.String),
  reporter: Schema.NullOr(Person),
  subtasks: Schema.Array(Schema.String),
});
export type Issue = typeof Issue.Type;

export const listSites = defineFunction({
  title: "List sites",
  description:
    "Lists the Jira sites an Atlassian account reaches, with the name, address and cloud id a call can pass as site.",
  error: Failure,
  id: "jira::sites::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ sites: Schema.Array(Site) }),
  readOnly: true,
});

export const searchIssues = defineFunction({
  title: "Search issues",
  description:
    "Finds Jira issues by JQL, such as assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC. Answers each issue's key, summary, status, type, priority, assignee and project; read one with jira::issues::get.",
  error: Failure,
  id: "jira::issues::search",
  input: Schema.Struct({
    account,
    fields: fieldsWanted,
    jql: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(10_000)
    ).annotate({
      description:
        "A JQL query. Jira refuses one without a restriction such as project = X.",
    }),
    limit,
    page_token: Schema.optionalKey(Schema.String),
    site,
  }),
  output: Schema.Struct({
    issues: Schema.Array(IssueSummary),
    next_page_token: Schema.NullOr(Schema.String).annotate({
      description: "Pass as page_token for the next page; null on the last.",
    }),
  }),
  readOnly: true,
});

export const getIssue = defineFunction({
  title: "Read an issue",
  description: `Reads one Jira issue: summary, description as text, status, type, priority, people, labels, dates, parent and subtasks. In the description ${READ_AS_WORDS}`,
  error: Failure,
  id: "jira::issues::get",
  input: Schema.Struct({ account, fields: fieldsWanted, key: IssueKey, site }),
  output: Issue,
  readOnly: true,
});

export const listTransitions = defineFunction({
  title: "List the next steps for an issue",
  description:
    "Lists the transitions a Jira issue can take now, each with the status it moves to.",
  error: Failure,
  id: "jira::transitions::list",
  input: Schema.Struct({ account, key: IssueKey, site }),
  output: Schema.Struct({ transitions: Schema.Array(Transition) }),
  readOnly: true,
});

export const listComments = defineFunction({
  title: "Read an issue's comments",
  description: `Lists the comments on a Jira issue, newest first, as text, where ${READ_AS_WORDS}`,
  error: Failure,
  id: "jira::comments::list",
  input: Schema.Struct({
    account,
    key: IssueKey,
    limit,
    site,
    start_at: startAt,
  }),
  output: Schema.Struct({
    comments: Schema.Array(Comment),
    next_start_at: NextStart,
  }),
  readOnly: true,
});

export const listProjects = defineFunction({
  title: "List projects",
  description:
    "Lists the Jira projects the account can see, optionally those whose key or name contains query.",
  error: Failure,
  id: "jira::projects::list",
  input: Schema.Struct({
    account,
    limit,
    query: Schema.optionalKey(Schema.String),
    site,
    start_at: startAt,
  }),
  output: Schema.Struct({
    next_start_at: NextStart,
    projects: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        key: Schema.String,
        name: Schema.String,
        type: Schema.NullOr(Schema.String),
      })
    ),
  }),
  readOnly: true,
});

export const IssueType = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  id: Schema.String,
  name: Schema.String,
  subtask: Schema.Boolean,
});

const More = Schema.Boolean.annotate({
  description:
    "true when Jira has more than these: they are read up to 2,000 and no further.",
});

export const listIssueTypes = defineFunction({
  title: "List kinds of issues",
  description:
    "Lists the issue types a person can create in a Jira project, for jira::issues::create.",
  error: Failure,
  id: "jira::issue-types::list",
  input: Schema.Struct({ account, project: ProjectKey, site }),
  output: Schema.Struct({ issue_types: Schema.Array(IssueType), more: More }),
  readOnly: true,
});

export const CreateField = Schema.Struct({
  allowed_values: Schema.NullOr(
    Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }))
  ).annotate({ description: "The values it takes, when Jira lists them." }),
  has_default: Schema.Boolean,
  id: Schema.String,
  name: Schema.String,
  required: Schema.Boolean,
  type: Schema.NullOr(
    Schema.String.annotate({
      description:
        "What it holds: string, number, user, option, array of option…",
    })
  ),
  values_without_id: Schema.Int.annotate({
    description:
      "How many more values it takes that Jira lists without an id, which are not in allowed_values.",
  }),
});

export const listCreateFields = defineFunction({
  title: "List what a new issue asks for",
  description:
    "Lists the fields of one issue type of a Jira project when creating an issue: which are required, what each holds and the values it allows.",
  error: Failure,
  id: "jira::create-fields::list",
  input: Schema.Struct({
    account,
    issue_type: Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "The issue type's name or id.",
    }),
    project: ProjectKey,
    site,
  }),
  output: Schema.Struct({ fields: Schema.Array(CreateField), more: More }),
  readOnly: true,
});

export const searchUsers = defineFunction({
  title: "Find people",
  description:
    "Finds Jira users by name or email, for their account id to assign or mention. When several fit, or next_start_at is not null, give more of the name or ask the person whom they mean.",
  error: Failure,
  id: "jira::users::search",
  input: Schema.Struct({
    account,
    limit,
    query: Schema.String.check(Schema.isMinLength(1)),
    site,
    start_at: startAt,
  }),
  output: Schema.Struct({
    next_start_at: Schema.NullOr(Schema.Int).annotate({
      description:
        "Pass as start_at to read on: there may be more users who match. null when these were all, or the first thousand, which is as far as Jira searches.",
    }),
    users: Schema.Array(
      Schema.Struct({
        account_id: Schema.String,
        active: Schema.Boolean,
        name: Schema.String,
      })
    ),
  }),
  readOnly: true,
});
