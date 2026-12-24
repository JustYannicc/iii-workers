import { given } from "connect/service";
// The handlers of what reaches the others in a document's threads: each waits for the person's
// approval, reads again what they read, then is one batchUpdate request.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { edit, one, rangeOf, replied } from "./batch.ts";
import {
  acceptSuggestion,
  createComment,
  deleteComment,
  deleteReply,
  deleteSuggestion,
  rejectSuggestion,
  replyComment,
  updateComment,
} from "./comment-asks.ts";
import { createSuggestion } from "./suggesting.ts";
import {
  isAllThatGoes,
  isAssignedTo,
  isBegunBy,
  isOnText,
  isPost,
  theDocumentNow,
  theThreadNow,
} from "./threads-now.ts";

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/response#InsertCommentResponse
const CommentReply = Schema.Struct({
  insertComment: Schema.Struct({
    commentThread: Schema.Struct({ commentId: Schema.String }),
  }),
});
const PostReply = Schema.Struct({
  addCommentReply: Schema.Struct({
    post: Schema.Struct({ postId: Schema.String }),
  }),
});

export const createCommentLive = implement(createComment, (input) =>
  Effect.gen(function* create() {
    yield* requirePersonApproval(createComment);
    const target = yield* isOnText(input);
    const { edited, replies } = yield* edit(target, [
      {
        insertComment: {
          content: input.content,
          range: rangeOf(input),
          ...given({ assigneeEmailAddress: input.assignee_email }),
        },
      },
    ]);
    const reply = yield* replied(replies, CommentReply);
    return {
      ...edited,
      comment_id: reply.insertComment.commentThread.commentId,
    };
  })
);

const threadOf = (input: {
  readonly comment_id?: string | undefined;
  readonly suggestion_id?: string | undefined;
}) => given({ commentId: input.comment_id, suggestionId: input.suggestion_id });

export const replyCommentLive = implement(replyComment, (input) =>
  Effect.gen(function* reply() {
    yield* requirePersonApproval(replyComment);
    const now = yield* theThreadNow(input);
    yield* isBegunBy(now, input.thread_text, input.thread_author);
    yield* isAssignedTo(now, input.assigned_now);
    const { edited, replies } = yield* edit(now.target, [
      {
        addCommentReply: {
          ...threadOf(input),
          post: given({
            assigneeEmail: input.assignee_email,
            commentAction: input.action,
            content: input.content,
          }),
        },
      },
    ]);
    const made = yield* replied(replies, PostReply);
    return { ...edited, post_id: made.addCommentReply.post.postId };
  })
);

export const updateCommentLive = implement(updateComment, (input) =>
  Effect.gen(function* update() {
    yield* requirePersonApproval(updateComment);
    const now = yield* theThreadNow(input);
    yield* isPost(now, input.post_id, input.content_now);
    return yield* one(now.target, {
      updateCommentPost: {
        ...threadOf(input),
        content: input.content,
        postId: input.post_id,
      },
    });
  })
);

export const deleteCommentLive = implement(deleteComment, (input) =>
  Effect.gen(function* remove() {
    yield* requirePersonApproval(deleteComment);
    const now = yield* theThreadNow(input);
    yield* isAllThatGoes(now, input.thread_text, input.reply_authors);
    return yield* one(now.target, {
      deleteComment: { commentId: input.comment_id },
    });
  })
);

export const deleteReplyLive = implement(deleteReply, (input) =>
  Effect.gen(function* remove() {
    yield* requirePersonApproval(deleteReply);
    const now = yield* theThreadNow(input);
    yield* isPost(now, input.post_id, input.content_now);
    return yield* one(now.target, {
      deleteCommentReply: { ...threadOf(input), postId: input.post_id },
    });
  })
);

export const acceptSuggestionLive = implement(acceptSuggestion, (input) =>
  Effect.gen(function* accept() {
    yield* requirePersonApproval(acceptSuggestion);
    const now = yield* theThreadNow(input);
    yield* isBegunBy(now, input.summary, input.suggested_by);
    return yield* one(now.target, {
      acceptSuggestion: { suggestionId: input.suggestion_id },
    });
  })
);

export const rejectSuggestionLive = implement(rejectSuggestion, (input) =>
  Effect.gen(function* reject() {
    yield* requirePersonApproval(rejectSuggestion);
    const now = yield* theThreadNow(input);
    yield* isBegunBy(now, input.summary, input.suggested_by);
    return yield* one(now.target, {
      rejectSuggestion: { suggestionId: input.suggestion_id },
    });
  })
);

export const deleteSuggestionLive = implement(deleteSuggestion, (input) =>
  Effect.gen(function* withdraw() {
    yield* requirePersonApproval(deleteSuggestion);
    const now = yield* theThreadNow(input);
    yield* isAllThatGoes(now, input.summary, input.reply_authors);
    return yield* one(now.target, {
      deleteSuggestion: { suggestionId: input.suggestion_id },
    });
  })
);

export const createSuggestionLive = implement(createSuggestion, (input) =>
  Effect.gen(function* propose() {
    yield* requirePersonApproval(createSuggestion);
    const { target } = yield* theDocumentNow(input);
    const { edited } = yield* edit(
      {
        ...target,
        mode: "suggest",
        required_revision_id:
          input.required_revision_id ?? target.required_revision_id,
      },
      input.requests
    );
    return edited;
  })
);

export const commentAskHandlers = [
  acceptSuggestionLive,
  createCommentLive,
  createSuggestionLive,
  deleteCommentLive,
  deleteReplyLive,
  deleteSuggestionLive,
  rejectSuggestionLive,
  replyCommentLive,
  updateCommentLive,
] as const;
