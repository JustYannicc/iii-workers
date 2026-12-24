// Issues found and read: one request each. Changing them is in issue-changes.ts.
import { Effect } from "effect";
import { implement } from "iii-effect";

import {
  Issue,
  listIssueNotes,
  listIssues,
  Note,
  viewIssue,
} from "./contracts.ts";
import { issueAt } from "./held.ts";
import { below, get, getPage, joined, listAt, pageOf } from "./requests.ts";
import { note } from "./service.ts";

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
