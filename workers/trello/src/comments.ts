// The comments on a card. Every change waits for the person's approval, then checks the card is the
// one they read about, and of a comment there that its first words and its author are what they read. It is looked for among its card's, page after
// page, which takes no right beyond reading boards; reading a comment by its id alone would.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAccount,
  asAsked,
  cardOf,
  heldTo,
  isCard,
  quoted,
} from "./approved.ts";
import { ENOUGH } from "./comment-contracts.ts";
import {
  By,
  createComment,
  deleteComment,
  describeCreateComment,
  describeDeleteComment,
  describeUpdateComment,
  listComments,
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

/** Its first 200 characters, and how many follow: an emoji counts as one, never cut in half. */
const beginningOf = (text: string) => {
  let starts_with = "";
  let count = 0;
  for (const character of text) {
    if (count < ENOUGH) {
      starts_with += character;
    }
    count += 1;
  }
  return { more_characters: Math.max(0, count - ENOUGH), starts_with };
};

const authorOf = ({ memberCreator }: typeof CommentAction.Type) => {
  const by = memberCreator ?? undefined;
  return by === undefined ? null : (by.fullName ?? by.username ?? null);
};

/** One page of a card's comments, the newest first: Trello answers 50 at a time. */
const commentsOn = (
  account: string | undefined,
  card: string,
  page: number | undefined
) =>
  service
    .send({
      account,
      method: "GET",
      params: { card },
      path: "/1/cards/{card}/actions",
      query: {
        fields: "data,date",
        filter: "commentCard",
        memberCreator_fields: "fullName,username",
        page,
      },
    })
    .pipe(service.as(Schema.Array(CommentAction)));

export const listCommentsLive = implement(
  listComments,
  ({ account, card_id, page }) =>
    note({ card_id }).pipe(
      Effect.andThen(commentsOn(account, card_id, page)),
      Effect.tap((comments) => note({ comments: comments.length })),
      Effect.map((actions) => ({
        comments: actions.map((action) => {
          const by = action.memberCreator ?? undefined;
          const comment = {
            ...toComment(action),
            author: authorOf(action),
            ...beginningOf(action.data.text),
          };
          return by === undefined ? comment : { ...comment, by };
        }),
      }))
    )
);

/** How many comments a page holds, and the last page Trello answers. */
const PAGE = 50;
const LAST_PAGE = 19;

const isComment = Effect.fnUntraced(function* isComment(
  comment: Omit<typeof updateComment.input.Type, "text">
) {
  const {
    account,
    author,
    card_id,
    id,
    more_characters = 0,
    starts_with,
  } = comment;
  yield* isCard(comment);
  let found: typeof CommentAction.Type | undefined;
  let page = 0;
  let more = true;
  while (more) {
    const actions: readonly (typeof CommentAction.Type)[] = yield* commentsOn(
      account,
      card_id,
      page
    );
    found = actions.find((action) => action.id === id);
    page += 1;
    more = found === undefined && actions.length === PAGE && page <= LAST_PAGE;
  }
  if (found === undefined) {
    return yield* heldTo("comment", id, false, "not_found");
  }
  const begins = beginningOf(found.data.text);
  return yield* heldTo(
    "comment",
    id,
    begins.starts_with === starts_with &&
      begins.more_characters === more_characters &&
      authorOf(found) === author
  );
});

export const createCommentLive = implement(createComment, ({ text, ...card }) =>
  Effect.gen(function* commenting() {
    yield* requirePersonApproval(createComment);
    yield* note({ card_id: card.card_id });
    yield* isCard(card);
    const made = yield* service
      .send({
        account: card.account,
        body: { text },
        method: "POST",
        params: { card: card.card_id },
        path: "/1/cards/{card}/actions/comments",
      })
      .pipe(service.as(CommentAction));
    yield* note({ comment_id: made.id });
    yield* asAsked(
      "comment",
      made.id,
      { text: [text, made.data.text] },
      "made"
    );
    return toComment(made);
  })
);

export const updateCommentLive = implement(
  updateComment,
  ({ text, ...comment }) =>
    Effect.gen(function* updating() {
      yield* requirePersonApproval(updateComment);
      yield* note({ card_id: comment.card_id, comment_id: comment.id });
      yield* isComment(comment);
      const changed = yield* service
        .send({
          account: comment.account,
          body: { text },
          method: "PUT",
          params: { comment: comment.id },
          path: "/1/actions/{comment}",
        })
        .pipe(service.as(CommentAction));
      yield* asAsked("comment", comment.id, {
        text: [text, changed.data.text],
      });
      return toComment(changed);
    })
);

export const deleteCommentLive = implement(deleteComment, (comment) =>
  Effect.gen(function* deleting() {
    yield* requirePersonApproval(deleteComment);
    yield* note({ card_id: comment.card_id, comment_id: comment.id });
    yield* isComment(comment);
    yield* service.send({
      account: comment.account,
      method: "DELETE",
      params: { comment: comment.id },
      path: "/1/actions/{comment}",
    });
    return { id: comment.id };
  })
);

/** A comment as the person reads it: whose it is, how it begins and where it is. */
const named = (comment: Omit<typeof deleteComment.input.Type, "account">) => {
  const { author, more_characters = 0, starts_with } = comment;
  const whose =
    author === null ? "by someone no longer on Trello" : `by ${quoted(author)}`;
  const words =
    more_characters === 0
      ? `, ${quoted(starts_with)}`
      : ` that begins ${quoted(starts_with)} (${more_characters} more ${more_characters === 1 ? "character" : "characters"})`;
  return `the comment ${whose}${words}, on ${cardOf(comment)}`;
};

export const describeCreateCommentLive = implementDescription(
  describeCreateComment,
  ({ account, text, ...card }: typeof createComment.input.Type) =>
    `Comment ${quoted(text)} on ${cardOf(card)}, as ${asAccount(account)}, for everyone who sees the board; those it mentions and those who follow the card are told`
);

export const describeUpdateCommentLive = implementDescription(
  describeUpdateComment,
  ({ account, text, ...comment }: typeof updateComment.input.Type) =>
    `Change ${named(comment)}, as ${asAccount(account)}, to say ${quoted(text)}, for everyone on the board`
);

export const describeDeleteCommentLive = implementDescription(
  describeDeleteComment,
  ({ account, ...comment }: typeof deleteComment.input.Type) =>
    `Delete ${named(comment)} for good, as ${asAccount(account)}, for everyone on the board`
);

export const commentsLive = [
  listCommentsLive,
  createCommentLive,
  updateCommentLive,
  deleteCommentLive,
  describeCreateCommentLive,
  describeUpdateCommentLive,
  describeDeleteCommentLive,
] as const;
