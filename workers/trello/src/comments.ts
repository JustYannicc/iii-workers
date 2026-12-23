// The comments on a card. Rewording and deleting one waits for the person's approval, then checks
// the comment begins as they read it. It is looked for among its card's, which takes no right
// beyond reading boards; reading a comment by its id alone would.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, quoted } from "./approved.ts";
import {
  By,
  deleteComment,
  describeDeleteComment,
  describeUpdateComment,
  listComments,
  NotWhatWasApproved,
  updateComment,
} from "./contracts.ts";
import { note, service } from "./service.ts";

/** A comment as Trello keeps it: a commentCard action, its text under data. */
const CommentAction = Schema.Struct({
  data: Schema.Struct({ text: Schema.String }),
  date: Schema.String,
  id: Schema.String,
  memberCreator: Schema.optionalKey(Schema.NullOr(By)),
});

const toComment = ({ data, date, id }: typeof CommentAction.Type) => ({
  date,
  id,
  text: data.text,
});

export const listCommentsLive = implement(
  listComments,
  ({ account, card_id, page }) =>
    note({ card_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          method: "GET",
          params: { card: card_id },
          path: "/1/cards/{card}/actions",
          query: {
            fields: "data,date",
            filter: "commentCard",
            memberCreator_fields: "fullName,username",
            page,
          },
        })
      ),
      service.as(Schema.Array(CommentAction)),
      Effect.tap((comments) => note({ comments: comments.length })),
      Effect.map((actions) => ({
        comments: actions.map((action) => {
          const by = action.memberCreator ?? undefined;
          return by === undefined
            ? toComment(action)
            : { ...toComment(action), by };
        }),
      }))
    )
);

/** Most actions Trello answers at once. */
const MOST = 1000;

const beginsSo = Effect.fnUntraced(function* beginsSo(comment: {
  readonly account?: string;
  readonly card_id: string;
  readonly id: string;
  readonly starts_with: string;
}) {
  const { account, card_id, id, starts_with } = comment;
  const found = yield* service
    .send({
      account,
      method: "GET",
      params: { card: card_id },
      path: "/1/cards/{card}/actions",
      query: {
        fields: "data,date",
        filter: "commentCard",
        limit: MOST,
        memberCreator: false,
      },
    })
    .pipe(service.as(Schema.Array(CommentAction)));
  const text = found.find((action) => action.id === id)?.data.text;
  if (text?.startsWith(starts_with) !== true) {
    yield* new NotWhatWasApproved({
      approved: starts_with,
      id,
      what: "comment",
    });
  }
});

export const updateCommentLive = implement(
  updateComment,
  ({ text, ...comment }) =>
    Effect.gen(function* updating() {
      yield* requirePersonApproval(updateComment);
      yield* note({ card_id: comment.card_id, comment_id: comment.id });
      yield* beginsSo(comment);
      const changed = yield* service
        .send({
          account: comment.account,
          body: { text },
          method: "PUT",
          params: { comment: comment.id },
          path: "/1/actions/{comment}",
        })
        .pipe(service.as(CommentAction));
      return toComment(changed);
    })
);

export const deleteCommentLive = implement(deleteComment, (comment) =>
  Effect.gen(function* deleting() {
    yield* requirePersonApproval(deleteComment);
    yield* note({ card_id: comment.card_id, comment_id: comment.id });
    yield* beginsSo(comment);
    yield* service.send({
      account: comment.account,
      method: "DELETE",
      params: { comment: comment.id },
      path: "/1/actions/{comment}",
    });
    return { id: comment.id };
  })
);

export const describeUpdateCommentLive = implementDescription(
  describeUpdateComment,
  ({ account, card_id, starts_with, text }: typeof updateComment.input.Type) =>
    `Change the comment that begins ${quoted(starts_with)} on Trello card ${card_id}, as ${asAccount(account)}, to say ${quoted(text)}, for everyone on the board`
);

export const describeDeleteCommentLive = implementDescription(
  describeDeleteComment,
  ({ account, card_id, starts_with }: typeof deleteComment.input.Type) =>
    `Delete the comment that begins ${quoted(starts_with)} on Trello card ${card_id} for good, as ${asAccount(account)}, for everyone on the board`
);

export const commentsLive = [
  listCommentsLive,
  updateCommentLive,
  deleteCommentLive,
  describeUpdateCommentLive,
  describeDeleteCommentLive,
] as const;
