// Merge requests: find, read, open, change and merge them. Most are one request; a view adds who
// approved it. Reviewing one is in reviews.ts.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  Commit,
  createMr,
  Diff,
  diffMr,
  editMr,
  listMrCommits,
  listMrs,
  maybe,
  MergeRequest,
  mergeMr,
  PipelineSummary,
  Project,
  UnexpectedAnswer,
  User,
  viewMr,
} from "./contracts.ts";
import {
  below,
  get,
  getPage,
  givenKeys,
  joined,
  listAt,
  mrAt,
  pageOf,
  projectAt,
  write,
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

export const viewMrLive = implement(viewMr, ({ account, iid, project }) =>
  Effect.gen(function* view() {
    yield* note({ iid, project });
    const at = mrAt(project, iid);
    const [found, approvals] = yield* Effect.all(
      [
        get(
          account,
          at,
          Schema.Struct({
            ...MergeRequest.fields,
            changes_count: maybe(Schema.Union([Schema.String, Schema.Finite])),
            head_pipeline: maybe(PipelineSummary),
          })
        ),
        get(account, below(at, "/approvals"), Approvals),
      ],
      { concurrency: 2 }
    );
    const { changes_count, ...details } = found;
    const result = {
      ...details,
      approved_by: approvals.approved_by.map(({ user }) => user),
      ...(approvals.approvals_left === undefined
        ? {}
        : { approvals_left: approvals.approvals_left }),
      head_pipeline: found.head_pipeline ?? null,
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
      const found = yield* getPage(
        account,
        below(mrAt(project, iid), "/diffs"),
        Diff,
        page
      );
      return { diffs: found.items, next_page: found.next_page };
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

export const createMrLive = implement(
  createMr,
  ({ account, labels, project, target_branch, ...fields }) =>
    Effect.gen(function* create() {
      yield* note({ project, source_branch: fields.source_branch });
      // GitLab needs a target; the project's default branch is what its page offers.
      const target =
        target_branch ??
        (yield* get(account, projectAt(project), Project)).default_branch ??
        undefined;
      const created = yield* write(
        account,
        "POST",
        below(projectAt(project), "/merge_requests"),
        MergeRequest,
        { ...fields, labels: joined(labels), target_branch: target }
      );
      yield* note({ iid: created.iid });
      return created;
    })
);

export const editMrLive = implement(
  editMr,
  ({ account, add_labels, iid, project, remove_labels, state, ...fields }) => {
    const body = {
      ...fields,
      add_labels: joined(add_labels),
      remove_labels: joined(remove_labels),
      state_event: state,
    };
    // Which fields changed, never what they were changed to.
    return note({
      changed: givenKeys(body),
      iid,
      project,
    }).pipe(
      Effect.andThen(
        write(account, "PUT", mrAt(project, iid), MergeRequest, body)
      )
    );
  }
);

export const mergeMrLive = implement(
  mergeMr,
  ({
    account,
    iid,
    project,
    remove_source_branch,
    when_pipeline_succeeds,
    ...fields
  }) =>
    note({ iid, project, when_pipeline_succeeds }).pipe(
      Effect.andThen(
        write(
          account,
          "PUT",
          below(mrAt(project, iid), "/merge"),
          MergeRequest,
          {
            ...fields,
            // auto_merge from GitLab 17.11; older instances know only the first name.
            auto_merge: when_pipeline_succeeds,
            merge_when_pipeline_succeeds: when_pipeline_succeeds,
            should_remove_source_branch: remove_source_branch,
          }
        )
      )
    )
);
