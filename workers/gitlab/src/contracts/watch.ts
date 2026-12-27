/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// One chat follows one merge request, issue or pipeline until it is done: `gitlab::mr::watch`,
// `gitlab::issue::watch`, `gitlab::pipeline::watch` and their siblings. Events carry ids, states and
// days, never a title, a comment, a person or the project's path; an answer also says the thing as
// the caller named it.
import { Schema } from "effect";
import { defineWatch } from "iii-effect-adapters/watch-contract";
import { takesOnly } from "person-approval/line";

import { account, Iid, NumericId, ProjectId } from "./shapes.ts";

const named = {
  account: Schema.String,
  project_id: Schema.Int.annotate({
    description: "The project's numeric id, which every function takes too.",
  }),
};
const lastComment = Schema.NullOr(Schema.Int).annotate({
  description:
    "The newest comment by somebody other than the account; null when there is none.",
});
const GONE =
  "gone when GitLab no longer shows it to the account: deleted, or out of its reach.";

/** What a watch says of a merge request. */
export const MrState = Schema.Struct({
  ...named,
  iid: Iid,
  last_comment_id: lastComment,
  merge_status: Schema.NullOr(Schema.String).annotate({
    description:
      "GitLab's own word for whether it can be merged at this moment (detailed_merge_status), such as checking or ci_still_running.",
  }),
  pipeline: Schema.NullOr(
    Schema.Struct({
      finished_at: Schema.NullOr(Schema.String),
      id: Schema.Int,
      status: Schema.String,
    })
  ).annotate({ description: "The pipeline of its newest commit." }),
  standing: Schema.Literals([
    "mergeable",
    "conflict",
    "needs_rebase",
    "changes_requested",
    "not_yet",
  ]).annotate({
    description:
      "What merge_status last came to. It stays as it was while GitLab checks again; mergeable and changes_requested also stay while a pipeline runs.",
  }),
  standing_sha: Schema.NullOr(Schema.String).annotate({
    description: "The commit standing was found at.",
  }),
  state: Schema.Literals(["open", "merged", "closed", "gone"]).annotate({
    description: GONE,
  }),
});
export type MrState = typeof MrState.Type;

export const WatchedMr = Schema.Struct({
  account,
  iid: Iid,
  project: ProjectId,
});
export type WatchedMr = typeof WatchedMr.Type;

export const mrWatch = defineWatch({
  called: "a GitLab merge request",
  doneWhen: "merged, closed or gone",
  kinds:
    "pipeline_failed, conflict, needs_rebase, changes_requested, mergeable or commented (by somebody else, in a review thread too), and at the end merged, closed or gone",
  prefix: "gitlab::mr",
  readWith: "gitlab::mr::view",
  snapshot: MrState,
  takesOnly,
  thing: WatchedMr,
});

/** What a watch says of an issue. */
export const IssueState = Schema.Struct({
  ...named,
  assigned_to_me: Schema.Boolean.annotate({
    description: "Whether the account is one of its assignees.",
  }),
  due: Schema.NullOr(Schema.String).annotate({
    description: "The day it is due; null when it has none.",
  }),
  iid: Iid,
  last_comment_id: lastComment,
  state: Schema.Literals(["open", "closed", "gone"]).annotate({
    description: GONE,
  }),
});
export type IssueState = typeof IssueState.Type;

export const WatchedIssue = WatchedMr;
export type WatchedIssue = WatchedMr;

export const issueWatch = defineWatch({
  called: "a GitLab issue",
  doneWhen: "closed or gone",
  kinds:
    "assigned (to the account), commented (by somebody else) or rescheduled, and at the end closed or gone",
  prefix: "gitlab::issue",
  readWith: "gitlab::issue::view",
  snapshot: IssueState,
  takesOnly,
  thing: WatchedIssue,
});

/** What a watch says of a pipeline. */
export const PipelineState = Schema.Struct({
  ...named,
  pipeline_id: NumericId,
  status: Schema.String.annotate({
    description: `GitLab's own status, such as running, manual, success or failed; ${GONE}`,
  }),
  waiting_since: Schema.NullOr(Schema.String).annotate({
    description:
      "Since when it waits for a person to start a manual job; null while it does not.",
  }),
});
export type PipelineState = typeof PipelineState.Type;

export const WatchedPipeline = Schema.Struct({
  account,
  pipeline_id: NumericId,
  project: ProjectId,
});
export type WatchedPipeline = typeof WatchedPipeline.Type;

export const pipelineWatch = defineWatch({
  called: "a GitLab pipeline",
  doneWhen: "over (success, failed, canceled or skipped) or gone",
  kinds:
    "waits_for_person (a manual job has to be started), and at the end success, failed, canceled, skipped or gone",
  prefix: "gitlab::pipeline",
  readWith: "gitlab::pipeline::view",
  snapshot: PipelineState,
  takesOnly,
  thing: WatchedPipeline,
});

export const {
  onEvent: mrEvent,
  unwatch: unwatchMr,
  watch: watchMr,
  watchLook: lookAtMrs,
  watchStatus: mrWatchStatus,
} = mrWatch;
export const {
  onEvent: issueEvent,
  unwatch: unwatchIssue,
  watch: watchIssue,
  watchLook: lookAtIssues,
  watchStatus: issueWatchStatus,
} = issueWatch;
export const {
  onEvent: pipelineEvent,
  unwatch: unwatchPipeline,
  watch: watchPipeline,
  watchLook: lookAtPipelines,
  watchStatus: pipelineWatchStatus,
} = pipelineWatch;
