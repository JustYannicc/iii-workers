// The watch of one issue: how it is read, and what about it is news.
import { Effect, Schema } from "effect";
import { watching } from "iii-effect-adapters/watch";
import type { Seen } from "iii-effect-adapters/watch";

import { maybe } from "./contracts.ts";
import { issueWatch } from "./contracts/watch.ts";
import type { IssueState, WatchedIssue } from "./contracts/watch.ts";
import { below, get, projectAt } from "./requests.ts";
import {
  every,
  isCommented,
  lastCommentOf,
  ownId,
  progress,
  projectOf,
  seenChanged,
  seenOr,
  versionOf,
  quota,
  withAccount,
} from "./watched.ts";

/** An issue as far as a watch needs it: no title, description, label or name. */
const WatchIssue = Schema.Struct({
  assignees: Schema.Array(Schema.Struct({ id: Schema.Int })),
  due_date: maybe(Schema.String),
  project_id: Schema.Int,
  state: Schema.String,
  updated_at: Schema.String,
  user_notes_count: maybe(Schema.Int),
});

export const lookAtIssue = (
  { account, iid, project }: WatchedIssue,
  before: Seen<IssueState> | undefined
) => {
  const where = below(projectAt(projectOf(project, before)), "/issues/{iid}", {
    iid,
  });
  return get(account, where, WatchIssue).pipe(
    seenOr(
      before,
      (was): IssueState => ({ ...was, state: "gone" }),
      Effect.fn("gitlab.issueSeen")(function* issueSeen(
        issue: typeof WatchIssue.Type
      ) {
        const state = issue.state === "closed" ? "closed" : "open";
        yield* seenChanged(before, versionOf(issue), {
          account,
          iid,
          kind: "issue",
          project: String(issue.project_id),
        });
        const own =
          issue.assignees.length === 0 ? undefined : yield* ownId(account);
        return {
          snapshot: {
            account: account ?? "",
            assigned_to_me: issue.assignees.some(({ id }) => id === own),
            due: issue.due_date ?? null,
            iid,
            last_comment_id:
              state === "open"
                ? yield* lastCommentOf(
                    account,
                    below(where, "/notes"),
                    versionOf(issue),
                    before
                  )
                : (before?.snapshot.last_comment_id ?? null),
            project_id: issue.project_id,
            state,
          },
          version: versionOf(issue),
        };
      })
    )
  );
};

/** What a person would act on. A label, a title or a milestone is not. */
export const issueNews = (told: IssueState, now: IssueState) => [
  ...(now.assigned_to_me && !told.assigned_to_me ? ["assigned"] : []),
  ...(isCommented(told, now) ? ["commented"] : []),
  ...(told.due === now.due ? [] : ["rescheduled"]),
];

export const issueWatching = watching({
  contract: issueWatch,
  done: ({ state }) => (state === "open" ? undefined : state),
  every,
  look: lookAtIssue,
  news: (told, now) => (now.state === "open" ? issueNews(told, now) : []),
  progress,
  quota,
  withAccount,
});
