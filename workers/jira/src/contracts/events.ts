/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a connected Atlassian account reports by itself: a Jira issue of the person's that changed.
// Ids and Jira's own times only: no key, summary, text, status name or person.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { accountRemoved } from "removed-accounts/contract";

import { NumericId } from "./shared.ts";

/** `jira::on-issue-changed`: one issue the account reported, is assigned or watches. */
export const IssueChanged = Schema.Struct({
  account: Schema.String.annotate({
    description: "The connected Atlassian account that sees it.",
  }),
  at: Schema.String.annotate({
    description: "When Jira last changed it (RFC 3339, UTC).",
  }),
  by_account: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether this account did it itself: created the issue, made the last move, or wrote every new comment. Left out where Jira does not say who did, as for changed.",
    })
  ),
  comment_id: Schema.optionalKey(
    NumericId.annotate({
      description:
        "With kind commented: the newest new comment, by somebody else if any of them is.",
    })
  ),
  event_id: Schema.String.annotate({
    description:
      "The same for the same change: one can come twice, so act once per event_id. The account, the site, the issue and Jira's time of the change.",
  }),
  issue_id: NumericId.annotate({
    description:
      "The issue's numeric id, which jira::issues::get takes as its key too, and which stays when it moves to another project.",
  }),
  kind: Schema.Literals([
    "created",
    "done",
    "status_changed",
    "commented",
    "changed",
  ]).annotate({
    description:
      "The most that happened since the last check. done: moved to a status in Jira's done category. status_changed: moved to any other status, reopening included. commented: a new comment. changed: anything else that moves Jira's change time, such as a field or an edited comment, and what Jira would not say more about.",
  }),
  site: Schema.String.annotate({
    description:
      "The cloud id of its Jira site, for the site argument of the worker's functions.",
  }),
});
export type IssueChanged = typeof IssueChanged.Type;

// An event of iii's kind: only this worker calls it, others observe it. The webhooks an app may
// register for a person need an address Jira can reach, so the worker asks, while something observes.
export const issueChanged = defineFunction({
  description:
    "Called by jira once per change of an issue the account reported, is assigned or watches, on any of its sites. Observe it and filter on input.kind and input.account. Only jira calls it. Read it with `jira::issues::get` { key: issue_id, site, account }.",
  id: "jira::on-issue-changed",
  input: IssueChanged,
  output: IssueChanged,
  private: true,
});

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("jira");
