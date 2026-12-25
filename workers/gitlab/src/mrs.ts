// Merge requests found and read. Most are one request; a view adds who approved it. Changing,
// merging and reviewing them is in mr-changes.ts.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { checksOf } from "./checks.ts";
import {
  Commit,
  Diff,
  diffMr,
  Discussion,
  listMrCommits,
  listMrDiscussions,
  listMrs,
  maybe,
  MergeRequest,
  PipelineSummary,
  UnexpectedAnswer,
  User,
  viewMr,
} from "./contracts.ts";
import { environmentsUp, Merges, startsBy } from "./deploys.ts";
import { versionDuring } from "./heads.ts";
import { mayRebase } from "./held.ts";
import {
  below,
  get,
  getPage,
  joined,
  listAt,
  mrAt,
  pageOf,
  projectAt,
} from "./requests.ts";
import { note } from "./service.ts";

export const listMrsLive = implement(
  listMrs,
  ({
    account,
    assignee,
    author,
    group,
    labels,
    project,
    reviewer,
    scope,
    ...rest
  }) =>
    Effect.gen(function* list() {
      const {
        order_by,
        page,
        per_page,
        search,
        sort,
        source_branch,
        state,
        target_branch,
      } = rest;
      yield* note({ group, project, scope, state });
      const paging = yield* pageOf({ page, per_page });
      const someone = [assignee, author, reviewer].some(
        (name) => name !== undefined
      );
      // Across GitLab a list is someone's: the account's own unless a person is named.
      const across = project === undefined && group === undefined;
      const whose = across
        ? (scope ?? (someone ? "all" : "assigned_to_me"))
        : scope;
      const path = listAt("merge_requests", { group, project });
      const found = yield* getPage(account, path, MergeRequest, {
        assignee_username: assignee,
        author_username: author,
        labels: joined(labels),
        order_by,
        reviewer_username: reviewer,
        scope: whose,
        search,
        sort,
        source_branch,
        state: state ?? "opened",
        target_branch,
        ...paging,
      });
      yield* note({ found: found.items.length });
      return { merge_requests: found.items, next_page: found.next_page };
    })
);

const Approvals = Schema.Struct({
  approvals_left: Schema.optionalKey(Schema.Int),
  approved_by: Schema.Array(Schema.Struct({ user: User })),
});

/** What a merge would do besides, as the project stands. */
const mergeDoes = (
  project: typeof Merges.Type,
  up: Effect.Success<ReturnType<typeof environmentsUp>>
) => ({
  may_rebase: mayRebase(project),
  ...given(startsBy(project, up)),
});

export const viewMrLive = implement(viewMr, ({ account, iid, project }) =>
  Effect.gen(function* view() {
    yield* note({ iid, project });
    const at = mrAt(project, iid);
    const [found, approvals, there, up] = yield* Effect.all(
      [
        get(
          account,
          at,
          Schema.Struct({
            ...MergeRequest.fields,
            changes_count: maybe(Schema.Union([Schema.String, Schema.Finite])),
            head_pipeline: maybe(PipelineSummary),
            source_project_id: maybe(Schema.Int),
          })
        ),
        get(account, below(at, "/approvals"), Approvals),
        // Only says what a merge would do: never a reason to fail the view.
        get(account, projectAt(project), Merges).pipe(Effect.option),
        environmentsUp(account, project),
      ],
      { concurrency: 4 }
    );
    const { changes_count, source_project_id, ...details } = found;
    const checks = yield* checksOf({
      ...details,
      account,
      project,
      source_project_id,
    });
    const result = {
      ...details,
      checks,
      approved_by: approvals.approved_by.map(({ user }) => user),
      ...(approvals.approvals_left === undefined
        ? {}
        : { approvals_left: approvals.approvals_left }),
      head_pipeline: found.head_pipeline ?? null,
      ...(there._tag === "Some" && mergeDoes(there.value, up)),
    };
    return changes_count === null || changes_count === undefined
      ? result
      : { ...result, changes_count: String(changes_count) };
  })
);

export const diffMrLive = implement(
  diffMr,
  ({ account, iid, project, ...paging }) =>
    Effect.gen(function* diff() {
      yield* note({ iid, project });
      const page = yield* pageOf(paging);
      // The changes come without their head, and a push can come between two pages.
      const { met, result } = yield* versionDuring(
        { account, iid, project },
        getPage(account, below(mrAt(project, iid), "/diffs"), Diff, page)
      );
      return {
        diffs: result.items,
        next_page: result.next_page,
        ...met,
      };
    })
);

const isDateText = Schema.is(Schema.String);
const commitFromGitLab = Schema.Struct({
  ...Commit.fields,
  committed_date: maybe(Schema.String),
  // Only validate the fallback when the commit date is missing.
  created_at: Schema.optionalKey(Schema.Unknown),
});

export const listMrCommitsLive = implement(
  listMrCommits,
  ({ account, iid, project, ...paging }) =>
    Effect.gen(function* readCommits() {
      yield* note({ iid, project });
      const page = yield* pageOf(paging);
      const found = yield* getPage(
        account,
        below(mrAt(project, iid), "/commits"),
        commitFromGitLab,
        page
      );
      const commits = [];
      for (const { committed_date, created_at, ...commit } of found.items) {
        const primary = committed_date?.trim() ?? "";
        const date =
          primary === "" && isDateText(created_at)
            ? created_at.trim()
            : primary;
        if (date === "") {
          return yield* new UnexpectedAnswer({
            reason:
              "GitLab returned a merge request commit without a commit date",
            service: "GitLab",
          });
        }
        commits.push({ ...commit, committed_date: date });
      }
      return { commits, next_page: found.next_page };
    })
);

export const listMrDiscussionsLive = implement(
  listMrDiscussions,
  ({ account, iid, project, ...paging }) =>
    Effect.gen(function* discussions() {
      yield* note({ iid, project });
      const page = yield* pageOf(paging);
      const found = yield* getPage(
        account,
        below(mrAt(project, iid), "/discussions"),
        Discussion,
        page
      );
      return { discussions: found.items, next_page: found.next_page };
    })
);
