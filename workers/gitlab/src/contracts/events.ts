/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a connected GitLab account reports by itself: a merge request or an issue of the person's
// that changed, and a pipeline of theirs that finished. Ids and states only: no title, text, label,
// branch or person.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { accountRemoved } from "removed-accounts/contract";

import { Iid, NumericId, optional } from "./shapes.ts";

const fields = {
  account: Schema.String.annotate({
    description: "The connected GitLab account that sees it.",
  }),
  event_id: Schema.String.annotate({
    description:
      "The same for the same change: one can come twice, so act once per event_id. The account, the record and GitLab's time of the change.",
  }),
  project: Schema.String.annotate({
    description:
      "The numeric id of its project, as text, for the project argument of the worker's functions.",
  }),
};
const at = Schema.String.annotate({
  description: "When GitLab last changed it (RFC 3339, UTC).",
});
const byAccount = (did: string) =>
  optional(
    Schema.Boolean,
    `Whether this account ${did} it itself. Left out where GitLab does not say who did, as for changed.`
  );

/** `gitlab::on-merge-request-changed`: one merge request of the person's, as it is now. */
export const MergeRequestChanged = Schema.Struct({
  ...fields,
  at,
  by_account: byAccount("opened, merged or closed"),
  iid: Iid.annotate({
    description: "The merge request's number in the project, 12 for !12.",
  }),
  kind: Schema.Literals(["created", "changed", "merged", "closed"]).annotate({
    description:
      "The most that happened since the last check: one opened and merged in between comes once, as merged. changed is anything else that moves GitLab's change time: a push, a comment, an approval, a label, a reviewer, reopening.",
  }),
});
export type MergeRequestChanged = typeof MergeRequestChanged.Type;

/** `gitlab::on-issue-changed`: one issue of the person's, as it is now. */
export const IssueChanged = Schema.Struct({
  ...fields,
  at,
  by_account: byAccount("opened, closed or reopened"),
  confidential: optional(
    Schema.Boolean,
    "Whether GitLab shows it only to some of the project's members, so what is read from it stays private. Left out when GitLab did not say."
  ),
  iid: Iid.annotate({
    description: "The issue's number in the project, 12 for #12.",
  }),
  kind: Schema.Literals(["created", "changed", "closed", "reopened"]).annotate({
    description:
      "The most that happened since the last check: one opened and closed in between comes once, as closed. changed is anything else that moves GitLab's change time: a comment, a label, an assignee, a due date.",
  }),
});
export type IssueChanged = typeof IssueChanged.Type;

/** `gitlab::on-pipeline-finished`: one pipeline the account started, once it is over. */
export const PipelineFinished = Schema.Struct({
  ...fields,
  at: Schema.String.annotate({
    description: "When it finished (RFC 3339, UTC).",
  }),
  kind: Schema.Literals(["succeeded", "failed", "canceled"]).annotate({
    description: "How it ended. Run again, it is reported again.",
  }),
  merge_request_iid: optional(
    Iid,
    "The number of the merge request it ran for, when GitLab names one."
  ),
  pipeline_id: NumericId.annotate({ description: "The pipeline's id." }),
});
export type PipelineFinished = typeof PipelineFinished.Type;

// Events of iii's kind: only this worker calls them, others observe them. GitLab's webhooks belong
// to a project or group and need an address they can reach, so the worker asks, while something
// observes.
export const mergeRequestChanged = defineFunction({
  description:
    "Called by gitlab once per change of a merge request the account opened, is assigned or reviews, in any project. Observe it and filter on input.kind and input.account. Only gitlab calls it. Read it with `gitlab::mr::view` { project, iid, account }.",
  id: "gitlab::on-merge-request-changed",
  input: MergeRequestChanged,
  output: MergeRequestChanged,
  private: true,
});

export const issueChanged = defineFunction({
  description:
    "Called by gitlab once per change of an issue the account opened or is assigned, in any project. Observe it and filter on input.kind and input.account. Only gitlab calls it. Read it with `gitlab::issue::view` { project, iid, account }.",
  id: "gitlab::on-issue-changed",
  input: IssueChanged,
  output: IssueChanged,
  private: true,
});

export const pipelineFinished = defineFunction({
  description:
    "Called by gitlab once per pipeline the account started that succeeded, failed or was canceled, in any project. Needs GitLab 19.3 or later. Observe it and filter on input.kind and input.account. Only gitlab calls it. Read it with `gitlab::pipeline::view` { project, pipeline_id, account }.",
  id: "gitlab::on-pipeline-finished",
  input: PipelineFinished,
  output: PipelineFinished,
  private: true,
});

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("gitlab");
