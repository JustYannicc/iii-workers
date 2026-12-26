/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The watch of one merge request: how it is read, and what about it is news.
import { Effect, Schema } from "effect";
import { watching } from "iii-effect-adapters/watch";
import type { Seen } from "iii-effect-adapters/watch";

import { maybe } from "./contracts.ts";
import { mrWatch } from "./contracts/watch.ts";
import type { MrState, WatchedMr } from "./contracts/watch.ts";
import { below, get, mrAt } from "./requests.ts";
import {
  every,
  isCommented,
  lastCommentOf,
  progress,
  projectOf,
  seenChanged,
  seenOr,
  versionOf,
  quota,
  withAccount,
} from "./watched.ts";

/** A merge request as far as a watch needs it: no title, branch, label or person. */
const RawMr = Schema.Struct({
  detailed_merge_status: maybe(Schema.String),
  has_conflicts: maybe(Schema.Boolean),
  head_pipeline: maybe(
    Schema.Struct({
      finished_at: maybe(Schema.String),
      id: Schema.Int,
      status: Schema.String,
    })
  ),
  project_id: Schema.Int,
  sha: maybe(Schema.String),
  state: Schema.String,
  updated_at: Schema.String,
  user_notes_count: maybe(Schema.Int),
});
type RawMr = typeof RawMr.Type;

// GitLab's detailed_merge_status, https://docs.gitlab.com/api/merge_requests/#merge-status.
// While git has not tested the merge (has_conflicts is false then too), and while GitLab merges
// (the state is locked), nothing is known.
const UNSETTLED = new Set(["checking", "not_open", "preparing", "unchecked"]);
// What a push alone brings back until machines are done: no reason to say mergeable once more.
const WAITS_FOR_MACHINES = new Set([
  "approvals_syncing",
  "ci_must_pass",
  "ci_still_running",
  "security_policy_pipeline_check",
  "status_checks_must_pass",
]);
// A pipeline that goes no further by itself: then ci_must_pass is no longer a matter of time.
const STOPPED = new Set(["canceled", "failed", "manual", "skipped"]);

// What a push alone does not make news once more.
const ONCE = new Set<MrState["standing"]>(["changes_requested", "mergeable"]);

type Standing = Pick<MrState, "standing" | "standing_sha">;

/** What GitLab's word on merging comes to, given what it came to before. */
export const standingOf = (
  mr: Pick<
    RawMr,
    "detailed_merge_status" | "has_conflicts" | "head_pipeline" | "sha"
  >,
  before: Standing | undefined
): Standing => {
  const status = mr.detailed_merge_status ?? "";
  if (UNSETTLED.has(status)) {
    return {
      standing: before?.standing ?? "not_yet",
      standing_sha: before?.standing_sha ?? null,
    };
  }
  const now = (standing: MrState["standing"]) => ({
    standing,
    standing_sha: mr.sha ?? null,
  });
  // A draft in conflict is called draft_status: has_conflicts still says it.
  if (status === "conflict" || mr.has_conflicts === true) {
    return now("conflict");
  }
  if (status === "need_rebase") {
    return now("needs_rebase");
  }
  if (status === "requested_changes") {
    return now("changes_requested");
  }
  const isWaiting =
    WAITS_FOR_MACHINES.has(status) &&
    !STOPPED.has(mr.head_pipeline?.status ?? "");
  if (isWaiting && before !== undefined && ONCE.has(before.standing)) {
    return now(before.standing);
  }
  return now(status === "mergeable" ? "mergeable" : "not_yet");
};

const stateOf = (state: string) =>
  state === "merged" || state === "closed" ? state : "open";

export const lookAtMr = (
  { account, iid, project }: WatchedMr,
  before: Seen<MrState> | undefined
) => {
  const where = mrAt(projectOf(project, before), iid);
  return get(account, where, RawMr).pipe(
    seenOr(
      before,
      (was): MrState => ({ ...was, state: "gone" }),
      Effect.fn("gitlab.mrSeen")(function* mrSeen(mr: RawMr) {
        const state = stateOf(mr.state);
        yield* seenChanged(before, versionOf(mr), {
          account,
          iid,
          kind: "pull_request",
          project: String(mr.project_id),
        });
        const { finished_at, id, status } = mr.head_pipeline ?? {};
        return {
          snapshot: {
            account: account ?? "",
            iid,
            last_comment_id:
              state === "open"
                ? yield* lastCommentOf(
                    account,
                    below(where, "/notes"),
                    versionOf(mr),
                    before
                  )
                : (before?.snapshot.last_comment_id ?? null),
            merge_status: mr.detailed_merge_status ?? null,
            pipeline:
              id === undefined || status === undefined
                ? null
                : { finished_at: finished_at ?? null, id, status },
            project_id: mr.project_id,
            ...standingOf(mr, before?.snapshot),
            state,
          },
          version: versionOf(mr),
        };
      })
    )
  );
};

/** A failure not told yet: another pipeline's, or the same one's after its jobs ran again. */
const isNewFailure = (told: MrState["pipeline"], now: MrState["pipeline"]) =>
  now?.status === "failed" &&
  !(
    told?.status === "failed" &&
    told.id === now.id &&
    told.finished_at === now.finished_at
  );

/**
 * What stands in the way of merging now and was not told: also the same again at a newer commit,
 * as a failure of a newer pipeline is. A push alone says neither mergeable nor changes_requested
 * once more.
 */
const newStanding = (told: MrState, now: MrState) => {
  if (now.standing === "not_yet") {
    return [];
  }
  const isSame =
    now.standing === told.standing &&
    (ONCE.has(now.standing) || now.standing_sha === told.standing_sha);
  return isSame ? [] : [now.standing];
};

/** What a person would act on. A push, a label, a title or a pipeline that passed is not. */
export const mrNews = (told: MrState, now: MrState) => [
  ...(isNewFailure(told.pipeline, now.pipeline) ? ["pipeline_failed"] : []),
  ...newStanding(told, now),
  ...(isCommented(told, now) ? ["commented"] : []),
];

export const mrWatching = watching({
  contract: mrWatch,
  done: ({ state }) => (state === "open" ? undefined : state),
  every,
  look: lookAtMr,
  news: (told, now) => (now.state === "open" ? mrNews(told, now) : []),
  progress,
  quota,
  withAccount,
});
