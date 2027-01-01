// Why a merge request is not merged or approved, in words. GitLab refuses with a status alone; the
// merge request, read once more, says the rest. It also takes a merge it does not make yet.
import { ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";

import { maybe, MergeRequest } from "./contracts.ts";
import { below, get, getPage, mrAt, projectAt, reworded } from "./requests.ts";
import type { Which } from "./requests.ts";

// GitLab's detailed_merge_status, https://docs.gitlab.com/api/merge_requests/#merge-status.
const STANDS = new Map([
  ["approvals_syncing", "GitLab is still counting its approvals"],
  ["checking", "GitLab is still testing whether it merges cleanly"],
  ["ci_must_pass", "its pipeline has to pass first"],
  ["ci_still_running", "its pipeline is still running"],
  ["commits_status", "its source branch is gone or has no commits"],
  ["conflict", "it conflicts with its target branch"],
  ["discussions_not_resolved", "it has threads that are not resolved"],
  ["draft_status", "it is a draft"],
  ["jira_association_missing", "its title or description names no Jira issue"],
  ["locked_lfs_files", "somebody else has locked LFS files it changes"],
  ["locked_paths", "somebody else has locked paths it changes"],
  ["merge_request_blocked", "another merge request blocks it"],
  ["merge_time", "it is set to merge only after a later time"],
  ["need_rebase", "it has to be rebased first"],
  ["not_approved", "it still needs approvals"],
  ["preparing", "GitLab is still preparing its diff"],
  ["requested_changes", "a reviewer asked for changes"],
  [
    "security_policy_pipeline_check",
    "a security policy wants every pipeline of its head to pass",
  ],
  ["security_policy_violations", "it breaks a security policy"],
  ["status_checks_must_pass", "its status checks have to pass first"],
  ["title_regex", "its title is not written as the project asks"],
  ["unchecked", "GitLab has not tested yet whether it merges cleanly"],
]);

/** Why GitLab does not merge it now, in words that go on after "it can't go in:". */
export const standsInTheWay = (status: string) =>
  STANDS.get(status) ?? `GitLab says ${status}`;

const STATES = new Map([
  ["closed", "it is closed"],
  ["locked", "GitLab is merging it already"],
  ["merged", "it is merged already"],
]);

const Now = Schema.Struct({
  detailed_merge_status: maybe(Schema.String),
  sha: maybe(Schema.String),
  state: Schema.String,
});

/** What was asked for, and the head that was given. */
interface Asked {
  readonly sha: string | undefined;
  readonly verb: "approve" | "merge" | "rebase" | "stop";
}

const MAY_NOT = {
  approve: "this account may not approve it, or has approved it already.",
  merge: "this account may not merge it.",
  rebase:
    "this account may not push to its branch, that branch is gone, or it is protected from being rewritten.",
  stop: "this account may not stop it.",
} as const satisfies Readonly<Record<Asked["verb"], string>>;

const whyNot = (
  status: number,
  { sha, verb }: Asked,
  now: typeof Now.Type
): string => {
  if (status === 401 || status === 403) {
    return MAY_NOT[verb];
  }
  const over = STATES.get(now.state);
  if (over !== undefined) {
    return `${over}.`;
  }
  if (status === 409 && verb === "rebase") {
    return "GitLab could not start it at that moment. Try again in a moment.";
  }
  if (status === 409 && sha !== undefined) {
    if (now.sha !== sha) {
      return `its head is now ${now.sha ?? "another one"}, not ${sha}. Read what came since.`;
    }
    return verb === "approve"
      ? "its diff changed though its head did not, as when it gets another target branch, so this sha is refused every time. Read the current diff (gitlab::mr::diff), ask the person, and then approve without sha."
      : "GitLab found another head than the one given, though it stands at that one now. Read it again.";
  }
  const takesHead = verb === "approve" || verb === "merge";
  if (status === 400 && sha === undefined && takesHead) {
    return "this GitLab may ask for the head commit: give sha, the head that was read.";
  }
  const stands = STANDS.get(now.detailed_merge_status ?? "");
  // Only merging waits for these.
  return stands === undefined || verb !== "merge"
    ? `GitLab gives no reason; its merge status is ${now.detailed_merge_status ?? "not known"}.`
    : `${stands} (${now.detailed_merge_status}).`;
};

const EXPLAINED = new Set([400, 401, 403, 405, 409, 422]);

/**
 * Give a refusal the reason GitLab left out: the same ServiceRefused, its reason in words, as the
 * merge request stands a moment later. When that can't be read either, the refusal stays as it
 * came.
 */
export const sayingWhy =
  ({ account, iid, project }: Which, asked: Asked) =>
  <A, E, R>(act: Effect.Effect<A, E, R>) =>
    act.pipe(
      Effect.tapError((failure) =>
        failure instanceof ServiceRefused && EXPLAINED.has(failure.status)
          ? get(account, mrAt(project, iid), Now).pipe(
              Effect.option,
              Effect.flatMap((now) =>
                now._tag === "None"
                  ? Effect.void
                  : Effect.fail(
                      reworded(
                        failure,
                        `GitLab did not ${asked.verb} it. As it stands now, ${whyNot(failure.status, asked, now.value)}`
                      )
                    )
              )
            )
          : Effect.void
      )
    );

const Open = Schema.Struct({
  iid: Schema.Int,
  source_project_id: maybe(Schema.Int),
  web_url: Schema.String,
});

/**
 * GitLab refuses to open a second merge request from one branch into another with 409 and does not hand
 * on which one is there: this names it. Where none is found, the refusal stays as it came.
 */
export const sayingWhichIsOpen =
  ({
    account,
    id,
    source_branch,
    target_branch,
  }: {
    readonly account: string | undefined;
    /** The project it was to be opened in, which is where it comes from too. */
    readonly id: number;
    readonly source_branch: string;
    readonly target_branch: string | undefined;
  }) =>
  <A, E, R>(open: Effect.Effect<A, E, R>) =>
    open.pipe(
      Effect.tapError((failure) =>
        failure instanceof ServiceRefused && failure.status === 409
          ? getPage(
              account,
              below(projectAt(String(id)), "/merge_requests"),
              Open,
              { per_page: 100, source_branch, state: "opened", target_branch }
            ).pipe(
              Effect.option,
              Effect.flatMap((found) => {
                const there =
                  found._tag === "None"
                    ? undefined
                    : found.value.items.find(
                        ({ source_project_id }) => source_project_id === id
                      );
                return there === undefined
                  ? Effect.void
                  : Effect.fail(
                      reworded(
                        failure,
                        `Nothing was opened: !${there.iid} is open already from this branch into that one (${there.web_url}). Read it with gitlab::mr::view and change it with gitlab::mr::edit instead.`
                      )
                    );
              })
            )
          : Effect.void
      )
    );

/** What GitLab answers a merge with, taken or made. */
export const Merging = Schema.Struct({
  ...MergeRequest.fields,
  merge_error: maybe(Schema.String),
  // Whether it is set to merge by itself, whichever way: GitLab calls it by its first one still.
  merge_when_pipeline_succeeds: maybe(Schema.Boolean),
});

/** What to answer for one that was merged before anybody was asked to. */
export const mergedBefore = (
  head: string | null | undefined,
  seen: string | undefined
) => ({
  merged: true,
  note:
    seen === undefined || head === seen
      ? "It was merged already, so nothing was done."
      : `It was merged already, so nothing was done, and with another head than the one given: ${head ?? "GitLab does not name it"}. Read what came since.`,
  unchanged: true,
});

const no = (why_not: string) => ({ merged: false, why_not });

/** Whether it is merged, as the answer's state says, and what it waits for when it is not. */
export const outcomeOf = (
  { merge_error, merge_when_pipeline_succeeds, state }: typeof Merging.Type,
  isLater: boolean
) => {
  if (state === "merged") {
    return { merged: true };
  }
  if (state === "locked") {
    return no(
      "GitLab is merging it right now. Look again with gitlab::mr::view."
    );
  }
  const failed = merge_error ?? "";
  // Setting it to merge later leaves the error of an earlier try where it was.
  const beside =
    failed === ""
      ? ""
      : ` GitLab also names an error, which can be from an earlier try: ${failed}`;
  if (merge_when_pipeline_succeeds === true) {
    return no(
      `Nothing is merged yet: it is set to merge by itself once its pipeline succeeds and nothing else holds it up.${beside}`
    );
  }
  if (isLater) {
    return no(
      merge_when_pipeline_succeeds === false
        ? `Nothing is merged, and GitLab did not set it to merge by itself. Look at it with gitlab::mr::view.${beside}`
        : `Nothing is merged yet: GitLab was asked to merge it by itself later and does not say whether it will. Look at it with gitlab::mr::view.${beside}`
    );
  }
  return no(
    failed === ""
      ? `Nothing is merged yet: GitLab took the request, and the merge request is still ${state}. Look again with gitlab::mr::view.`
      : `Nothing is merged: ${failed}`
  );
};
