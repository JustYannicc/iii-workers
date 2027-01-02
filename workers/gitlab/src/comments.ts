// The account's own comments, changed or deleted, on a merge request or an issue. What stands there is
// read first: somebody may have changed it since, and only the account's own words are its to change.
import { ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  deleteComment,
  editComment,
  editCommentAny,
  Note,
} from "./contracts.ts";
import {
  alsoFound,
  beforehand,
  isGone,
  isOpenEnd,
  isSameText,
  saysStill,
  sent,
} from "./ending.ts";
import { isIssue, isMr, issueAt } from "./held.ts";
import { inOwn, namesNobody, theirIssue } from "./own.ts";
import { below, change, fixedAt, get, mrAt, write } from "./requests.ts";
import { API, note } from "./service.ts";

type Which = Pick<
  typeof deleteComment.input.Type,
  "account" | "comment_id" | "iid" | "kind" | "project" | "title_now"
>;

const commentAt = ({ comment_id, iid, kind, project }: Which) =>
  below(
    kind === "issue" ? issueAt(project, iid) : mrAt(project, iid),
    "/notes/{comment_id}",
    { comment_id }
  );

const Me = Schema.Struct({ id: Schema.Int });

const notTheirs = (reason: string) =>
  new ServiceRefused({
    reason: `${reason}, and nothing was changed. Only the account's own comments are changed here.`,
    service: "GitLab",
    status: 403,
  });

/** The comment as it stands, once it is known to be the account's own. */
const ownComment = Effect.fnUntraced(function* ownComment(which: Which) {
  const { account, kind } = which;
  yield* kind === "issue" ? isIssue(which) : isMr(which);
  const [there, me] = yield* Effect.all(
    [
      get(account, commentAt(which), Note),
      get(account, fixedAt(`${API}/user`), Me),
    ],
    { concurrency: 2 }
  );
  if (there.system) {
    return yield* notTheirs("GitLab itself wrote this one");
  }
  return there.author.id === me.id
    ? there
    : yield* notTheirs("somebody else wrote this comment");
});

const editing = ({ body, was, ...which }: typeof editComment.input.Type) =>
  Effect.gen(function* edit() {
    const { account, comment_id, iid, kind, project } = which;
    yield* note({ comment_id, iid, kind, project });
    const there = yield* beforehand(ownComment(which));
    if (isSameText(there.body, body)) {
      return { comment: there, unchanged: true };
    }
    yield* saysStill("the comment", there.body, was);
    const changed = yield* Effect.result(
      sent(write(account, "PUT", commentAt(which), Note, { body }))
    );
    if (changed._tag === "Success") {
      return { comment: changed.success, unchanged: false };
    }
    const { failure } = changed;
    if (!isOpenEnd(failure)) {
      return yield* failure;
    }
    // Looked at once before anybody sends it again, as a new comment is (posted.ts).
    const now = yield* Effect.option(get(account, commentAt(which), Note));
    if (now._tag === "None") {
      return yield* failure;
    }
    const comment = now.value;
    if (isSameText(comment.body.trim(), body.trim())) {
      return { comment, unchanged: false };
    }
    return yield* alsoFound(
      failure,
      isSameText(comment.body, there.body)
        ? "A moment later the comment still said what it said before, but the change can still come."
        : "A moment later the comment said neither the old text nor the new one: read it again."
    );
  });

export const editCommentLive = implement(editComment, (input) =>
  beforehand(
    inOwn(
      editCommentAny,
      input,
      namesNobody([input.body]),
      ...(input.kind === "issue" ? [theirIssue(input.iid)] : [])
    )
  ).pipe(Effect.flatMap(editing))
);
export const editCommentAnyLive = implement(editCommentAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(editCommentAny);
    return yield* editing(input);
  })
);

const WAS_GONE = {
  note: "The comment is not there any more.",
  unchanged: true,
};

const deleting = ({ was, ...which }: typeof deleteComment.input.Type) =>
  Effect.gen(function* remove() {
    const { account, comment_id, iid, kind, project } = which;
    yield* note({ comment_id, iid, kind, project });
    const before = yield* beforehand(ownComment(which));
    yield* saysStill("the comment", before.body, was);
    const deleted = yield* Effect.result(
      sent(change({ account, method: "DELETE", ...commentAt(which) }))
    );
    if (deleted._tag === "Success") {
      return { before, unchanged: false };
    }
    const { failure } = deleted;
    if (isGone(failure)) {
      return WAS_GONE;
    }
    if (!isOpenEnd(failure)) {
      return yield* failure;
    }
    const now = yield* Effect.result(get(account, commentAt(which), Note));
    if (now._tag === "Failure") {
      return isGone(now.failure)
        ? { before, unchanged: false }
        : yield* failure;
    }
    return yield* alsoFound(
      failure,
      "A moment later the comment was still there, but it can still go."
    );
  });

export const deleteCommentLive = implement(deleteComment, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(deleteComment);
    return yield* deleting(input);
  })
);

/** What each does after its approval, for the person's own click on a page (items/change.ts). */
export const acts = { delete: deleting, edit: editing };
