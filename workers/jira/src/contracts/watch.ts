/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// One chat follows one issue until it is done: `jira::issues::watch` and its siblings. Events
// carry ids, states and days, never a summary, a comment, a person, a name or an address; an answer
// also says the thing as the caller named it, with its site.
import { Schema } from "effect";
import { defineWatch } from "iii-effect-adapters/watch-contract";
import { takesOnly } from "person-approval/line";

import { account, IssueKey, site } from "./shared.ts";

/** What a watch says of the issue. */
export const IssueState = Schema.Struct({
  account: Schema.String,
  assigned_to_me: Schema.Boolean.annotate({
    description: "Whether the account is its assignee.",
  }),
  due: Schema.NullOr(Schema.String).annotate({
    description: "The day it is due; null when it has none.",
  }),
  issue_id: Schema.String.annotate({
    description:
      "The issue's numeric id, which every function takes as its key too.",
  }),
  last_comment_id: Schema.NullOr(Schema.String).annotate({
    description:
      "The newest comment by somebody other than the account; null when there is none.",
  }),
  priority_id: Schema.NullOr(Schema.String),
  site_id: Schema.String.annotate({
    description: "The site's cloud id, which every function takes as site.",
  }),
  state: Schema.Literals(["open", "done", "gone"]).annotate({
    description:
      "done when its status is in Jira's done category; gone when Jira no longer shows it to the account: deleted, or out of its reach.",
  }),
  status_id: Schema.String,
});
export type IssueState = typeof IssueState.Type;

export const WatchedIssue = Schema.Struct({ account, key: IssueKey, site });
export type WatchedIssue = typeof WatchedIssue.Type;

export const issueWatch = defineWatch({
  called: "a Jira issue",
  doneWhen: "done (its status is in the done category) or gone",
  kinds:
    "status_changed, assigned (to the account), commented (by somebody else), rescheduled or priority_changed, and at the end done or gone",
  prefix: "jira::issues",
  readWith: "jira::issues::get",
  snapshot: IssueState,
  takesOnly,
  thing: WatchedIssue,
});

export const {
  onEvent: issueEvent,
  unwatch: unwatchIssue,
  watch: watchIssue,
  watchLook: lookAtIssues,
  watchStatus: issueWatchStatus,
} = issueWatch;
