// Issues: one request each, but closing with a comment, which is two.
import { Effect } from "effect";
import { implement } from "iii-effect";

import {
  closeIssue,
  commentIssue,
  createIssue,
  editIssue,
  Issue,
  listIssueNotes,
  listIssues,
  Note,
  viewIssue,
} from "./contracts.ts";
import {
  below,
  get,
  getPage,
  givenKeys,
  joined,
  listAt,
  pageOf,
  projectAt,
  write,
} from "./requests.ts";
import { note } from "./service.ts";

const issueAt = (project: string, iid: number) =>
  below(projectAt(project), "/issues/{iid}", { iid });

export const listIssuesLive = implement(
  listIssues,
  ({ account, assignee, author, group, labels, project, scope, ...rest }) =>
    Effect.gen(function* list() {
      const { milestone, order_by, page, per_page, search, sort, state } = rest;
      yield* note({ group, project, scope, state });
      const paging = yield* pageOf({ page, per_page });
      const someone = assignee !== undefined || author !== undefined;
      // Across GitLab a list is someone's: the account's own unless a person is named.
      const across = project === undefined && group === undefined;
      const whose = across
        ? (scope ?? (someone ? "all" : "assigned_to_me"))
        : scope;
      const found = yield* getPage(
        account,
        listAt("issues", { group, project }),
        Issue,
        {
          assignee_username: assignee,
          author_username: author,
          labels: joined(labels),
          milestone,
          order_by,
          scope: whose,
          search,
          sort,
          state: state ?? "opened",
          ...paging,
        }
      );
      yield* note({ found: found.items.length });
      return { issues: found.items, next_page: found.next_page };
    })
);

export const viewIssueLive = implement(viewIssue, ({ account, iid, project }) =>
  note({ iid, project }).pipe(
    Effect.andThen(get(account, issueAt(project, iid), Issue))
  )
);

export const listIssueNotesLive = implement(
  listIssueNotes,
  ({ account, activity_filter, iid, project, sort, ...paging }) =>
    Effect.gen(function* notes() {
      yield* note({ iid, project });
      const page = yield* pageOf(paging);
      const found = yield* getPage(
        account,
        below(issueAt(project, iid), "/notes"),
        Note,
        {
          activity_filter,
          order_by: "created_at",
          sort: sort ?? "asc",
          ...page,
        }
      );
      return { next_page: found.next_page, notes: found.items };
    })
);

export const createIssueLive = implement(
  createIssue,
  ({ account, labels, project, ...fields }) =>
    note({ project }).pipe(
      Effect.andThen(
        write(account, "POST", below(projectAt(project), "/issues"), Issue, {
          ...fields,
          labels: joined(labels),
        })
      ),
      Effect.tap(({ iid }) => note({ iid }))
    )
);

export const editIssueLive = implement(
  editIssue,
  ({
    account,
    add_labels,
    due_date,
    iid,
    milestone_id,
    project,
    remove_labels,
    state,
    ...fields
  }) => {
    const body = {
      ...fields,
      add_labels: joined(add_labels),
      // GitLab clears a due date given as empty, and a milestone given as 0.
      due_date: due_date === null ? "" : due_date,
      milestone_id: milestone_id === null ? 0 : milestone_id,
      remove_labels: joined(remove_labels),
      state_event: state,
    };
    return note({
      changed: givenKeys(body),
      iid,
      project,
    }).pipe(
      Effect.andThen(write(account, "PUT", issueAt(project, iid), Issue, body))
    );
  }
);

export const closeIssueLive = implement(
  closeIssue,
  ({ account, comment, iid, project }) =>
    Effect.gen(function* close() {
      yield* note({ iid, project, with_comment: comment !== undefined });
      const at = issueAt(project, iid);
      if (comment !== undefined) {
        yield* write(account, "POST", below(at, "/notes"), Note, {
          body: comment,
        });
      }
      return yield* write(account, "PUT", at, Issue, { state_event: "close" });
    })
);

export const commentIssueLive = implement(
  commentIssue,
  ({ account, body, iid, project }) =>
    note({ iid, project }).pipe(
      Effect.andThen(
        write(account, "POST", below(issueAt(project, iid), "/notes"), Note, {
          body,
        })
      )
    )
);
