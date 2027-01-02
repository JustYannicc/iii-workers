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
import { allNamed } from "./contracts/people.ts";
import { edit } from "./editing.ts";
import {
  afterComment,
  idsOf,
  isIssue,
  issueAt,
  milestoneId,
  IssueText,
} from "./held.ts";
import {
  inOwn,
  leavesOut,
  namesNobody,
  takesNobodyOff,
  theirIssue,
} from "./own.ts";
import { below, get, joined, projectAt, write } from "./requests.ts";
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
    const milestone_id = yield* milestoneId(account, project, milestone);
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

const editing = (input: typeof editIssue.input.Type) =>
  Effect.gen(function* editsIssue() {
    const { account, add_labels, assignees, confidential } = input;
    const { description, due_date, iid, milestone, project } = input;
    const { remove_labels, state, title, title_now } = input;
    yield* note({ iid, project });
    const { lock_version, ...before } = yield* isIssue({
      account,
      iid,
      project,
      title_now,
    });
    const assignee_ids = yield* idsOf(account, assignees);
    const milestone_id = yield* milestoneId(account, project, milestone);
    const body = {
      add_labels: joined(add_labels),
      assignee_ids,
      confidential,
      description,
      // GitLab clears a due date given as empty.
      due_date: due_date === null ? "" : due_date,
      milestone_id,
      remove_labels: joined(remove_labels),
      state_event: state,
      title,
    };
    return yield* edit(input, body, {
      before,
      lock_version,
      look: get(account, issueAt(project, iid), IssueText),
      milestone: before.milestone,
      write: (fields) =>
        write(account, "PUT", issueAt(project, iid), Issue, { ...fields }),
    });
  });

export const editIssueLive = implement(editIssue, (input) =>
  inOwn(
    editIssueAny,
    input,
    leavesOut(
      input.confidential !== undefined,
      "it changes who can read the issue"
    ),
    namesNobody([input.title, input.description], ...allNamed(input)),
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

/** What each does after its approval, for the person's own click on a page (items/change.ts). */
export const acts = { close: closing, comment: commenting, edit: editing };
