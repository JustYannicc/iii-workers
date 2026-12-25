/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Atlassian account (the default without it), and `site`, the
// Jira site (the account's only one without it). Functions that change nothing are marked
// readOnly; every other one creates, edits, transitions, comments or deletes in a person's name.
import { Site } from "atlassian";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  CommentNotChanged,
  Extra,
  Failure,
  fieldsToSet,
  fieldsWanted,
  IssueKey,
  limit,
  NextStart,
  NumericId,
  Person,
  ProjectKey,
  site,
  startAt,
  text,
} from "./contracts/shared.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { SiteNotFound } from "atlassian";
export {
  ChoiceNotFound,
  CommentNotChanged,
  Failure,
  Person,
} from "./contracts/shared.ts";
export { downloadAttachment } from "./contracts/attachments.ts";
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
export { addWorklog, listWorklogs, Worklog } from "./contracts/worklogs.ts";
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
      description: "The description as plain text; formatting is not kept.",
    })
  ),
  due_date: Schema.NullOr(Schema.String),
  labels: Schema.Array(Schema.String),
  parent: Schema.NullOr(Schema.String),
  reporter: Schema.NullOr(Person),
  subtasks: Schema.Array(Schema.String),
});
export type Issue = typeof Issue.Type;

export const Comment = Schema.Struct({
  author: Schema.NullOr(Person),
  created: Schema.String,
  id: Schema.String,
  text: Schema.String.annotate({
    description: "The comment as plain text; formatting is not kept.",
  }),
  updated: Schema.String,
  visible_to: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Who alone can see the comment, such as role Administrators; absent when it is not restricted. jira::comments::update takes it.",
    })
  ),
});
export type Comment = typeof Comment.Type;

export const Transition = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  to: Schema.String.annotate({ description: "The status it moves to." }),
});

export const listSites = defineFunction({
  description:
    "Lists the Jira sites an Atlassian account reaches, with the name, address and cloud id a call can pass as site.",
  error: Failure,
  id: "jira::sites::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ sites: Schema.Array(Site) }),
  readOnly: true,
});

export const searchIssues = defineFunction({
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
  description:
    "Reads one Jira issue: summary, description as text, status, type, priority, people, labels, dates, parent and subtasks.",
  error: Failure,
  id: "jira::issues::get",
  input: Schema.Struct({ account, fields: fieldsWanted, key: IssueKey, site }),
  output: Issue,
  readOnly: true,
});

export const createIssue = defineFunction({
  description:
    "Creates a Jira issue in a project. jira::issue-types::list and jira::create-fields::list say which types the project has and which fields each needs.",
  error: Failure,
  id: "jira::issues::create",
  input: Schema.Struct({
    account,
    assignee_id: Schema.optionalKey(
      Schema.String.annotate({
        description: "Who to assign, by account id (jira::users::search).",
      })
    ),
    description: Schema.optionalKey(
      text("Plain text; blank lines part paragraphs.")
    ),
    due_date: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)).annotate({
        description: "YYYY-MM-DD.",
      })
    ),
    fields: fieldsToSet,
    issue_type: Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "The issue type's name, such as Task or Bug, or its id.",
    }),
    labels: Schema.optionalKey(Schema.Array(Schema.String)),
    parent: Schema.optionalKey(IssueKey),
    priority: Schema.optionalKey(
      Schema.String.annotate({
        description: "The priority's name, such as High.",
      })
    ),
    project: ProjectKey,
    site,
    summary: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(255)
    ),
  }),
  output: Schema.Struct({
    id: Schema.String,
    key: Schema.String,
    url: Schema.String,
  }),
});

export const updateIssue = defineFunction({
  description:
    "Changes fields of a Jira issue: summary, description, assignee, priority, labels, due date or any field by id. Fields left out stay as they are. To change the status, use jira::issues::transition.",
  error: Failure,
  id: "jira::issues::update",
  input: Schema.Struct({
    account,
    assignee_id: Schema.optionalKey(
      Schema.NullOr(Schema.String).annotate({
        description: "Who to assign, by account id; null leaves it unassigned.",
      })
    ),
    description: Schema.optionalKey(
      text(
        "Plain text, replacing the description; blank lines part paragraphs."
      )
    ),
    due_date: Schema.optionalKey(
      Schema.NullOr(
        Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u))
      )
    ),
    fields: fieldsToSet,
    key: IssueKey,
    labels: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "The labels it has afterwards, replacing the ones before.",
      })
    ),
    priority: Schema.optionalKey(Schema.String),
    site,
    summary: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255))
    ),
  }),
  output: Schema.Struct({ key: Schema.String }),
});

export const deleteIssue = defineFunction({
  description:
    "Deletes a Jira issue for good. An issue with subtasks is deleted only with delete_subtasks.",
  error: Failure,
  id: "jira::issues::delete",
  input: Schema.Struct({
    account,
    delete_subtasks: Schema.optionalKey(Schema.Boolean),
    key: IssueKey,
    site,
  }),
  output: Schema.Struct({ key: Schema.String }),
});

export const listTransitions = defineFunction({
  description:
    "Lists the transitions a Jira issue can take now, each with the status it moves to.",
  error: Failure,
  id: "jira::transitions::list",
  input: Schema.Struct({ account, key: IssueKey, site }),
  output: Schema.Struct({ transitions: Schema.Array(Transition) }),
  readOnly: true,
});

export const transitionIssue = defineFunction({
  description:
    "Moves a Jira issue along its workflow, by a transition's id or name or the status it moves to, such as Done; optionally with a comment.",
  error: Failure,
  id: "jira::issues::transition",
  input: Schema.Struct({
    account,
    comment: Schema.optionalKey(text("A comment to add with the move.")),
    fields: fieldsToSet,
    key: IssueKey,
    site,
    to: Schema.String.check(Schema.isMinLength(1)).annotate({
      description:
        "The transition's id or name, or the name of the status it moves to.",
    }),
  }),
  output: Schema.Struct({ key: Schema.String, transition: Transition }),
});

export const listComments = defineFunction({
  description: "Lists the comments on a Jira issue, newest first, as text.",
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

export const createComment = defineFunction({
  description: "Adds a comment to a Jira issue, in the person's name.",
  error: Failure,
  id: "jira::comments::create",
  input: Schema.Struct({
    account,
    key: IssueKey,
    site,
    text: text("Plain text; blank lines part paragraphs.").check(
      Schema.isMinLength(1)
    ),
  }),
  output: Comment,
});

export const updateComment = defineFunction({
  description:
    "Replaces the text of a comment on a Jira issue; the same people see it afterwards. For a comment only a role or group can see, the call names them in visible_to.",
  error: Schema.Union([Failure, CommentNotChanged]),
  id: "jira::comments::update",
  input: Schema.Struct({
    account,
    id: NumericId,
    key: IssueKey,
    site,
    text: text("Plain text; blank lines part paragraphs.").check(
      Schema.isMinLength(1)
    ),
    visible_to: Schema.optionalKey(
      Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(300)
      ).annotate({
        description:
          "Who alone can see the comment, exactly as jira::comments::list gives it, such as role Administrators or group jira-users. Needed for a restricted comment, which then stays visible only to them; left out for any other. It does not change who sees a comment.",
      })
    ),
  }),
  output: Comment,
});

export const deleteComment = defineFunction({
  description: "Deletes a comment from a Jira issue.",
  error: Failure,
  id: "jira::comments::delete",
  input: Schema.Struct({ account, id: NumericId, key: IssueKey, site }),
  output: Schema.Struct({ id: Schema.String }),
});

export const listProjects = defineFunction({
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

export const listIssueTypes = defineFunction({
  description:
    "Lists the issue types a person can create in a Jira project, for jira::issues::create.",
  error: Failure,
  id: "jira::issue-types::list",
  input: Schema.Struct({ account, project: ProjectKey, site }),
  output: Schema.Struct({ issue_types: Schema.Array(IssueType) }),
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
});

export const listCreateFields = defineFunction({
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
  output: Schema.Struct({ fields: Schema.Array(CreateField) }),
  readOnly: true,
});

export const searchUsers = defineFunction({
  description:
    "Finds Jira users by name or email, for their account id to assign or mention.",
  error: Failure,
  id: "jira::users::search",
  input: Schema.Struct({
    account,
    limit,
    query: Schema.String.check(Schema.isMinLength(1)),
    site,
  }),
  output: Schema.Struct({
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
