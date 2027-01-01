// Google returns the threads in one read of the file. The text of the file itself
// is not part of the answer, and a post's display name cannot establish authorship.
import { Effect, Schema } from "effect";

import type {
  Comment,
  Reply,
  getComment,
  getReply,
  listComments,
  listReplies,
} from "./contracts.ts";
import { refuse } from "./drive.ts";
import { driveTools, oneOf, pageOf, unreadable } from "./tools.ts";

const text = Schema.optionalKey(Schema.String);
const id = Schema.optionalKey(Schema.NonEmptyString);
const Post = Schema.Struct({
  authorName: text,
  content: text,
  modifiedTime: text,
  postId: id,
}).check(Schema.makeFilter((post) => Object.keys(post).length > 0));

const Thread = Schema.Struct({
  commentId: id,
  headPost: Schema.optionalKey(Post),
  replies: Schema.optionalKey(Schema.Array(Post)),
  status: Schema.optionalKey(
    Schema.Literals(["OPEN", "RESOLVED", "STATUS_UNSPECIFIED"])
  ),
}).check(Schema.makeFilter((thread) => Object.keys(thread).length > 0));

const Discussion = Schema.Struct({
  commentThreads: Schema.optionalKey(Schema.Array(Thread)),
  commentsNotSupported: Schema.optionalKey(Schema.Boolean),
});

const postOf = (post: typeof Post.Type | undefined) => ({
  author: { name: post?.authorName ?? null, email: null, me: null },
  content: post?.content ?? null,
  created_at: null,
  deleted: null,
  id: post?.postId ?? null,
  modified_at: post?.modifiedTime ?? null,
});

const replyOf = (post: typeof Post.Type): typeof Reply.Type => ({
  ...postOf(post),
  action: null,
});
const commentOf = (thread: typeof Thread.Type): typeof Comment.Type => ({
  ...postOf(thread.headPost),
  id: thread.commentId ?? thread.headPost?.postId ?? null,
  quoted: null,
  replies: thread.replies?.map(replyOf) ?? null,
  resolved:
    thread.status === "OPEN" || thread.status === "RESOLVED"
      ? thread.status === "RESOLVED"
      : null,
});

interface OnFile {
  readonly account?: string;
  readonly file_id: string;
  readonly include_deleted?: boolean;
}

const commentsOf = (input: OnFile) =>
  Effect.gen(function* read() {
    if (input.include_deleted === true) {
      return yield* refuse(
        400,
        "Google's tool cannot include deleted comments or replies"
      );
    }
    const { commentsNotSupported, commentThreads } = yield* driveTools.callTool(
      "read_file_content",
      {
        account: input.account,
        arguments: { fileId: input.file_id, includeComments: true },
      },
      Discussion
    );
    if (commentsNotSupported === true) {
      return yield* refuse(
        400,
        "Google's tool can only read comments on Docs, Sheets and Slides"
      );
    }
    if (commentThreads === undefined) {
      return yield* unreadable(
        "Google did not return a list of comment threads"
      );
    }
    if (
      commentThreads.some(
        ({ commentId, headPost }) =>
          commentId !== undefined &&
          headPost?.postId !== undefined &&
          commentId !== headPost.postId
      )
    ) {
      return yield* unreadable(
        "a comment thread and its first post have different ids"
      );
    }
    return commentThreads.map(commentOf);
  });

export const listCommentsByTools = (input: typeof listComments.input.Type) =>
  Effect.gen(function* list() {
    // The first post's edit time is not the time of the last change to the thread.
    if (input.since !== undefined) {
      return yield* refuse(
        400,
        "Google's tool cannot list comments changed since a given time"
      );
    }
    const { rows, next_page_token } = yield* pageOf(
      input,
      "comments",
      commentsOf(input)
    );
    return { comments: rows, next_page_token };
  });

export const getCommentByTools = (input: typeof getComment.input.Type) =>
  Effect.gen(function* get() {
    return yield* oneOf(yield* commentsOf(input), input.id);
  });

const repliesOf = (input: OnFile & { readonly comment_id: string }) =>
  Effect.gen(function* find() {
    const thread = yield* oneOf(yield* commentsOf(input), input.comment_id);
    if (thread.replies === null) {
      return yield* unreadable(
        "Google did not return the thread's list of replies"
      );
    }
    return thread.replies;
  });

export const listRepliesByTools = (input: typeof listReplies.input.Type) =>
  Effect.gen(function* list() {
    const { rows, next_page_token } = yield* pageOf(
      input,
      "replies",
      repliesOf(input)
    );
    return { replies: rows, next_page_token };
  });

export const getReplyByTools = (input: typeof getReply.input.Type) =>
  Effect.gen(function* get() {
    return yield* oneOf(yield* repliesOf(input), input.id);
  });
