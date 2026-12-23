// The comments on a card. Every change waits for the person's approval, then checks the card is the
// one they read about, and of a comment there that its first words and its author are what they read. It is looked for among its card's, page after
// page, which takes no right beyond reading boards; reading a comment by its id alone would.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAsked, cardOf, heldTo, isCard, isSeenBy } from "./approved.ts";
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
import { NotWhatWasApproved } from "./failures.ts";
import { note, service } from "./service.ts";
import { SEERS, seenBy } from "./visibility.ts";
import { fitted, quoted } from "./words.ts";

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

/** Hands on its text. */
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
    return yield* new NotWhatWasApproved({
      id,
      reason: "not_found",
      what: "comment",
    });
  }
  const { text } = found.data;
  const begins = beginningOf(text);
  yield* heldTo(
    "comment",
    id,
    begins.starts_with === starts_with &&
      begins.more_characters === more_characters &&
      authorOf(found) === author
  );
  return text;
});

export const createCommentLive = implement(
  createComment,
  ({ text, to_public_board, to_workspace_board, ...card }) =>
    Effect.gen(function* commenting() {
      yield* requirePersonApproval(createComment);
      yield* note({ card_id: card.card_id });
      const { idBoard } = yield* isCard(card);
      yield* isSeenBy(
        card.account,
        idBoard,
        seenBy({ to_public_board, to_workspace_board })
      );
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
      const before = { text: yield* isComment(comment) };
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
      return { ...toComment(changed), before };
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

/** A comment as the person reads it: whose it is and how it begins. */
const named = (
  {
    author,
    more_characters = 0,
    starts_with,
  }: Omit<typeof deleteComment.input.Type, "account">,
  most: number
) => {
  const whose =
    author === null
      ? "by someone no longer on Trello"
      : `by ${quoted(author, most)}`;
  const long =
    more_characters === 0
      ? ""
      : ` (${ENOUGH + more_characters} characters long)`;
  return `the comment ${whose}, ${quoted(starts_with, most)}${long},`;
};

export const describeCreateCommentLive = implementDescription(
  describeCreateComment,
  ({ account, text, ...card }: typeof createComment.input.Type) =>
    fitted(
      (most) =>
        `Comment ${quoted(text, most)} on ${cardOf(card, most)}: ${SEERS[seenBy(card)]} can read it, and those it mentions or who follow the card are told`,
      account,
      card.card_id
    )
);

export const describeUpdateCommentLive = implementDescription(
  describeUpdateComment,
  ({ account, text, ...comment }: typeof updateComment.input.Type) =>
    fitted(
      (most) =>
        `Change ${named(comment, most)} to say ${quoted(text, most)}, for everyone who sees ${cardOf(comment, most)}`,
      account,
      comment.id
    )
);

export const describeDeleteCommentLive = implementDescription(
  describeDeleteComment,
  ({ account, ...comment }: typeof deleteComment.input.Type) =>
    fitted(
      (most) =>
        `Delete ${named(comment, most)} for good, for everyone who sees ${cardOf(comment, most)}`,
      account,
      comment.id
    )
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
