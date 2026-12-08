// The handlers of comments and suggestions. Reading them is documents.get with comments included;
// changing them is one batchUpdate request each. The wide event gets counts, never what anyone
// wrote or who they are.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { edit, one, rangeOf, replied } from "./batch.ts";
import {
  acceptSuggestion,
  createComment,
  deleteComment,
  deleteReply,
  deleteSuggestion,
  listComments,
  listSuggestions,
  rejectSuggestion,
  replyComment,
  updateComment,
} from "./comments.ts";
import { within } from "./parts.ts";
import { fetchDocument } from "./read.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { anchorsOf, commentOf, suggestionOf, Threads } from "./threads.ts";

interface Thread {
  readonly head: { readonly created_at: string | null } | null;
  readonly replies: readonly unknown[];
}

/** Where a thread sorts: when it was started, then its id. */
const keyOf = (thread: Thread, id: string) =>
  `${thread.head?.created_at ?? ""}|${id}`;

/** A thread with its last replies left out until it fits `most` characters of JSON. */
const fitted = <A extends Thread>(thread: A, most: number): A => {
  let replies = [...thread.replies];
  while (
    replies.length > 0 &&
    JSON.stringify({ ...thread, replies }).length > most
  ) {
    replies = replies.slice(0, -1);
  }
  return {
    ...thread,
    replies,
    replies_cut: replies.length < thread.replies.length,
  };
};

/**
 * The threads after the cursor, oldest first, that fit `most` characters of JSON, at least one so
 * a long thread cannot stall the reading, and the cursor for the next page.
 */
const pageOf = <A extends Thread>(
  all: readonly A[],
  idOf: (thread: A) => string,
  after: string | undefined,
  most: number
) => {
  const sorted = all.toSorted((a, b) =>
    keyOf(a, idOf(a)).localeCompare(keyOf(b, idOf(b)))
  );
  const rest =
    after === undefined
      ? sorted
      : sorted.filter((thread) => keyOf(thread, idOf(thread)) > after);
  const fits = within(rest, most);
  const [first] = rest;
  const kept =
    fits.kept.length === 0 && first !== undefined
      ? [fitted(first, most)]
      : fits.kept;
  const last = kept.at(-1);
  const more = rest.length > kept.length && last !== undefined;
  return { cut: more, kept, next: more ? keyOf(last, idOf(last)) : null };
};

const threadsOf = (input: {
  readonly account?: string | undefined;
  readonly document_id: string;
  readonly tab_id?: string | undefined;
}) =>
  Effect.gen(function* threads() {
    const { raw, read } = yield* fetchDocument({ ...input, comments: true });
    const found = yield* Effect.succeed(raw).pipe(service.as(Threads));
    return { found, revision_id: read.revision_id };
  });

export const listCommentsLive = implement(listComments, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const { getMaxChars } = yield* settings.get;
    const { found, revision_id } = yield* threadsOf(input);
    const anchors = anchorsOf(found.tabs ?? []);
    const all = (found.comments ?? [])
      .map((each) => commentOf(each, anchors))
      .filter(
        (each) =>
          (input.status === undefined || each.status === input.status) &&
          (input.tab_id === undefined ||
            each.ranges.length === 0 ||
            each.ranges.some((range) => range.tab_id === input.tab_id))
      );
    const part = pageOf(
      all,
      (thread) => thread.comment_id,
      input.after,
      getMaxChars
    );
    log.set({ document: { comments: all.length, cut: part.cut } });
    return {
      comments: part.kept,
      cut: part.cut,
      next: part.next,
      revision_id,
    };
  })
);

export const listSuggestionsLive = implement(listSuggestions, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const { getMaxChars } = yield* settings.get;
    const { found, revision_id } = yield* threadsOf(input);
    const all = (found.suggestions ?? [])
      .map(suggestionOf)
      .filter(
        (each) => input.status === undefined || each.status === input.status
      );
    const part = pageOf(
      all,
      (thread) => thread.suggestion_id,
      input.after,
      getMaxChars
    );
    log.set({ document: { cut: part.cut, suggestions: all.length } });
    return {
      cut: part.cut,
      next: part.next,
      revision_id,
      suggestions: part.kept,
    };
  })
);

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
    const { edited, replies } = yield* edit(input, [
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
    const { edited, replies } = yield* edit(input, [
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
  one(input, {
    updateCommentPost: {
      ...threadOf(input),
      content: input.content,
      postId: input.post_id,
    },
  })
);

export const deleteCommentLive = implement(deleteComment, (input) =>
  one(input, { deleteComment: { commentId: input.comment_id } })
);

export const deleteReplyLive = implement(deleteReply, (input) =>
  one(input, {
    deleteCommentReply: { ...threadOf(input), postId: input.post_id },
  })
);

export const acceptSuggestionLive = implement(acceptSuggestion, (input) =>
  one(input, { acceptSuggestion: { suggestionId: input.suggestion_id } })
);

export const rejectSuggestionLive = implement(rejectSuggestion, (input) =>
  one(input, { rejectSuggestion: { suggestionId: input.suggestion_id } })
);

export const deleteSuggestionLive = implement(deleteSuggestion, (input) =>
  one(input, { deleteSuggestion: { suggestionId: input.suggestion_id } })
);

export const commentHandlers = [
  listCommentsLive,
  listSuggestionsLive,
  createCommentLive,
  replyCommentLive,
  updateCommentLive,
  deleteCommentLive,
  deleteReplyLive,
  acceptSuggestionLive,
  rejectSuggestionLive,
  deleteSuggestionLive,
] as const;
