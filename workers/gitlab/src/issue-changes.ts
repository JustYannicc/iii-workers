// Issues opened, changed, closed and commented on: once the person approved exactly this call, and
// the issue is the one they read about.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  closeIssue,
  commentIssue,
  createIssue,
  editIssue,
  Issue,
  Note,
} from "./contracts.ts";
import { idsOf, isIssue, issueAt, milestoneOf } from "./held.ts";
import { below, givenKeys, joined, projectAt, write } from "./requests.ts";
import { note } from "./service.ts";

export const createIssueLive = implement(
  createIssue,
  ({ account, assignees, labels, milestone, project, ...fields }) =>
    Effect.gen(function* create() {
      yield* requirePersonApproval(createIssue);
      yield* note({ project });
      const assignee_ids = yield* idsOf(account, assignees);
      const milestone_id =
        milestone === undefined
          ? undefined
          : yield* milestoneOf(account, project, milestone);
      const made = yield* write(
        account,
        "POST",
        below(projectAt(project), "/issues"),
        Issue,
        { ...fields, assignee_ids, labels: joined(labels), milestone_id }
      );
      yield* note({ iid: made.iid });
      return made;
    })
);

export const editIssueLive = implement(
  editIssue,
  ({
    account,
    add_labels,
    assignees,
    due_date,
    iid,
    milestone,
    project,
    remove_labels,
    state,
    title_now,
    ...fields
  }) =>
    Effect.gen(function* edit() {
      yield* requirePersonApproval(editIssue);
      yield* note({ iid, project });
      const before = yield* isIssue({ account, iid, project, title_now });
      const assignee_ids = yield* idsOf(account, assignees);
      // GitLab clears a milestone given as 0, and a due date given as empty.
      const milestone_id =
        milestone === undefined
          ? undefined
          : yield* milestone === null
              ? Effect.succeed(0)
              : milestoneOf(account, project, milestone);
      const body = {
        ...fields,
        add_labels: joined(add_labels),
        assignee_ids,
        due_date: due_date === null ? "" : due_date,
        milestone_id,
        remove_labels: joined(remove_labels),
        state_event: state,
      };
      yield* note({ changed: givenKeys(body) });
      const after = yield* write(
        account,
        "PUT",
        issueAt(project, iid),
        Issue,
        body
      );
      return { ...after, before };
    })
);

export const closeIssueLive = implement(closeIssue, ({ comment, ...issue }) =>
  Effect.gen(function* close() {
    yield* requirePersonApproval(closeIssue);
    const { account, iid, project } = issue;
    yield* note({ iid, project, with_comment: comment !== undefined });
    yield* isIssue(issue);
    const at = issueAt(project, iid);
    if (comment !== undefined) {
      yield* write(account, "POST", below(at, "/notes"), Note, {
        body: comment,
      });
    }
    return yield* write(account, "PUT", at, Issue, { state_event: "close" });
  })
);

export const commentIssueLive = implement(commentIssue, ({ body, ...issue }) =>
  Effect.gen(function* comment() {
    yield* requirePersonApproval(commentIssue);
    const { account, iid, project } = issue;
    yield* note({ iid, project });
    yield* isIssue(issue);
    return yield* write(
      account,
      "POST",
      below(issueAt(project, iid), "/notes"),
      Note,
      { body }
    );
  })
);
