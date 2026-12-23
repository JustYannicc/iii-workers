// One comment read, reworded or deleted. Both changes wait for the person's approval, then check
// the comment is the one they read: its first words and its file.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, heldTo, quoted } from "./approved.ts";
import { ENOUGH } from "./comment-contracts.ts";
import {
  Comment,
  deleteComment,
  describeDeleteComment,
  describeUpdateComment,
  getComment,
  updateComment,
} from "./contracts.ts";
import { todoist } from "./service.ts";

const CommentAnswer = Schema.Struct({
  ...Comment.fields,
  file_attachment: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        file_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
        // An attached link may have only this. Todoist's reference does not name it.
        title: Schema.optionalKey(Schema.NullOr(Schema.String)),
      })
    )
  ),
});

/** What a file Todoist has no name for is called. */
const UNNAMED = "a file without a name";

const nameOf = ({
  file_name,
  title,
}: NonNullable<(typeof CommentAnswer.Type)["file_attachment"]>) =>
  [file_name, title].find((name) => (name ?? "").trim() !== "") ?? UNNAMED;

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

const readComment = (account: string | undefined, id: string) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { comment: id },
      path: "/api/v1/comments/{comment}",
    })
    .pipe(
      todoist.as(CommentAnswer),
      Effect.map(({ file_attachment, ...comment }) => {
        const read = { ...comment, ...beginningOf(comment.content ?? "") };
        return file_attachment === undefined || file_attachment === null
          ? read
          : { ...read, file_name: nameOf(file_attachment) };
      })
    );

const isComment = (approved: {
  readonly account?: string;
  readonly file_name?: string;
  readonly id: string;
  readonly more_characters?: number;
  readonly starts_with: string;
}) =>
  readComment(approved.account, approved.id).pipe(
    Effect.flatMap((found) =>
      heldTo(
        "comment",
        approved.id,
        found.starts_with === approved.starts_with &&
          found.more_characters === (approved.more_characters ?? 0) &&
          ("file_name" in found ? found.file_name : undefined) ===
            approved.file_name
      )
    )
  );

export const getCommentLive = implement(getComment, ({ account, id }) =>
  readComment(account, id)
);

export const updateCommentLive = implement(
  updateComment,
  ({ content, ...comment }) =>
    Effect.gen(function* updating() {
      yield* requirePersonApproval(updateComment);
      yield* isComment(comment);
      return yield* todoist
        .send({
          account: comment.account,
          body: { content },
          method: "POST",
          params: { comment: comment.id },
          path: "/api/v1/comments/{comment}",
        })
        .pipe(todoist.as(Comment));
    })
);

export const deleteCommentLive = implement(deleteComment, (comment) =>
  Effect.gen(function* deleting() {
    yield* requirePersonApproval(deleteComment);
    yield* isComment(comment);
    yield* todoist.send({
      account: comment.account,
      method: "DELETE",
      params: { comment: comment.id },
      path: "/api/v1/comments/{comment}",
    });
    return { id: comment.id };
  })
);

/** A comment as the person reads it: all of it, or how it begins and how much follows; and its file. */
const named = ({
  file_name,
  id,
  more_characters = 0,
  starts_with,
}: Omit<typeof deleteComment.input.Type, "account">) => {
  const file = file_name === undefined ? "" : `the file ${quoted(file_name)}`;
  if (starts_with === "") {
    return `that is only ${file} (${id})`;
  }
  const words =
    more_characters === 0
      ? quoted(starts_with)
      : `that begins ${quoted(starts_with)} (${more_characters} more ${more_characters === 1 ? "character" : "characters"})`;
  return `${words} (${id})${file === "" ? "" : ` with ${file}`}`;
};

export const describeUpdateCommentLive = implementDescription(
  describeUpdateComment,
  ({ account, content, ...comment }: typeof updateComment.input.Type) =>
    `Change the Todoist comment ${named(comment)} of ${asAccount(account)} to say ${quoted(content)}, for everyone who sees it`
);

export const describeDeleteCommentLive = implementDescription(
  describeDeleteComment,
  ({ account, ...comment }: typeof deleteComment.input.Type) =>
    `Delete the Todoist comment ${named(comment)} of ${asAccount(account)} for good, for everyone who sees it`
);

export const commentChangesLive = [
  getCommentLive,
  updateCommentLive,
  deleteCommentLive,
  describeUpdateCommentLive,
  describeDeleteCommentLive,
] as const;
