// Issues opened, changed, closed and commented on, each as two functions: one looks first
// and runs only where it concerns nobody else (own.ts), the other once the person approved exactly
// this call. Either way the issue has to be called what the call says.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  closeIssue,
  closeIssueAny,
  commentIssue,
  commentIssueAny,
  createIssue,
  createIssueAny,
  editIssue,
  editIssueAny,
  Issue,
  Note,
} from "./contracts.ts";
import { afterComment, idsOf, isIssue, issueAt, milestoneOf } from "./held.ts";
import {
  inOwn,
  leavesOut,
  namesNobody,
  takesNobodyOff,
  theirIssue,
} from "./own.ts";
import { below, givenKeys, joined, projectAt, write } from "./requests.ts";
import { note } from "./service.ts";
import { isBlank } from "./texts.ts";

const opening = ({
  account,
  assignees,
  labels,
  milestone,
  project,
  ...fields
}: typeof createIssue.input.Type) =>
  Effect.gen(function* create() {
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
  });

export const createIssueLive = implement(createIssue, (input) =>
  inOwn(
    createIssueAny,
    input,
    leavesOut(
      isBlank(input.description),
      "without a description it gets the project's template, which may tell people and run commands"
    ),
    namesNobody([input.title, input.description], input.assignees)
  ).pipe(Effect.flatMap(opening))
);
export const createIssueAnyLive = implement(createIssueAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(createIssueAny);
    return yield* opening(input);
  })
);

const editing = ({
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
}: typeof editIssue.input.Type) =>
  Effect.gen(function* edit() {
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
  });

export const editIssueLive = implement(editIssue, (input) =>
  inOwn(
    editIssueAny,
    input,
    leavesOut(
      input.confidential !== undefined,
      "it changes who can read the issue"
    ),
    namesNobody([input.title, input.description], input.assignees),
    takesNobodyOff((project) => issueAt(project, input.iid), input),
    theirIssue(input.iid)
  ).pipe(Effect.flatMap(editing))
);
export const editIssueAnyLive = implement(editIssueAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(editIssueAny);
    return yield* editing(input);
  })
);

const closing = ({ comment, ...issue }: typeof closeIssue.input.Type) =>
  Effect.gen(function* close() {
    const { account, iid, project } = issue;
    yield* note({ iid, project, with_comment: comment !== undefined });
    yield* isIssue(issue);
    const at = issueAt(project, iid);
    if (comment !== undefined) {
      yield* write(account, "POST", below(at, "/notes"), Note, {
        body: comment,
      });
    }
    const closed = write(account, "PUT", at, Issue, { state_event: "close" });
    return yield* comment === undefined ? closed : afterComment(closed);
  });

export const closeIssueLive = implement(closeIssue, (input) =>
  inOwn(
    closeIssueAny,
    input,
    namesNobody([input.comment]),
    theirIssue(input.iid)
  ).pipe(Effect.flatMap(closing))
);
export const closeIssueAnyLive = implement(closeIssueAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(closeIssueAny);
    return yield* closing(input);
  })
);

const commenting = ({ body, ...issue }: typeof commentIssue.input.Type) =>
  Effect.gen(function* comment() {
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
  });

export const commentIssueLive = implement(commentIssue, (input) =>
  inOwn(
    commentIssueAny,
    input,
    namesNobody([input.body]),
    theirIssue(input.iid)
  ).pipe(Effect.flatMap(commenting))
);
export const commentIssueAnyLive = implement(commentIssueAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(commentIssueAny);
    return yield* commenting(input);
  })
);
