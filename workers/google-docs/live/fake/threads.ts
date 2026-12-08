// The fake's answers to requests about comments: adding one on a range, replying, resolving,
// editing and deleting posts. Suggestions are recorded and settled in fake.ts.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";

import type { Doc, Post } from "./model.ts";
import { fresh, rangeIn, RefusedError } from "./model.ts";

type Applier = (doc: Doc, body: unknown) => unknown;
const decode = Schema.decodeUnknownSync;
const Text = Schema.optionalKey(Schema.String);

const Thread = Schema.Struct({
  commentId: Text,
  postId: Text,
  suggestionId: Text,
});

/** The posts of the comment or suggestion a request names. */
const postsOf = (doc: Doc, body: unknown): Post[] => {
  const { commentId, suggestionId } = decode(Thread)(body);
  const posts =
    commentId === undefined
      ? doc.suggestions.find((each) => each.suggestionId === suggestionId)
          ?.posts
      : doc.comments.find((each) => each.commentId === commentId)?.posts;
  if (posts === undefined) {
    throw new RefusedError("No such comment or suggestion.");
  }
  return posts;
};

export const threads: Readonly<Record<string, Applier>> = {
  addCommentReply: (doc, body) => {
    const posts = postsOf(doc, body);
    const { post } = decode(
      Schema.Struct({
        post: Schema.Struct({
          assigneeEmail: Text,
          commentAction: Text,
          content: Text,
        }),
      })
    )(body);
    const postId = fresh("post.");
    posts.push({ ...post, content: post.content ?? "", postId });
    const { commentId } = decode(Thread)(body);
    const comment = doc.comments.find((each) => each.commentId === commentId);
    if (comment !== undefined && post.commentAction !== undefined) {
      comment.status = post.commentAction === "RESOLVE" ? "RESOLVED" : "OPEN";
    }
    return {
      addCommentReply: { post: { content: post.content ?? "", postId } },
    };
  },
  deleteComment: (doc, body) => {
    const { commentId } = decode(Thread)(body);
    if (!doc.comments.some((each) => each.commentId === commentId)) {
      throw new RefusedError(`No comment ${commentId}.`);
    }
    doc.comments = doc.comments.filter((each) => each.commentId !== commentId);
    return {};
  },
  deleteCommentReply: (doc, body) => {
    const posts = postsOf(doc, body);
    const { postId } = decode(Thread)(body);
    const at = posts.findIndex((post) => post.postId === postId);
    if (at < 1) {
      throw new RefusedError(`No reply ${postId}.`);
    }
    posts.splice(at, 1);
    return {};
  },
  insertComment: (doc, body) => {
    const request = decode(
      Schema.Struct({
        assigneeEmailAddress: Text,
        content: Schema.String,
        range: Schema.Unknown,
      })
    )(body);
    const range = rangeIn(doc, request.range);
    const commentId = fresh("comment.");
    doc.comments.push({
      commentId,
      end: range.endIndex,
      posts: [
        {
          content: request.content,
          postId: fresh("post."),
          ...(request.assigneeEmailAddress === undefined
            ? {}
            : { assigneeEmail: request.assigneeEmailAddress }),
        },
      ],
      quote: doc.text.slice(range.startIndex - 1, range.endIndex - 1),
      start: range.startIndex,
      status: "OPEN",
    });
    return { insertComment: { commentThread: { commentId, status: "OPEN" } } };
  },
  updateCommentPost: (doc, body) => {
    const posts = postsOf(doc, body);
    const request = decode(
      Schema.Struct({ content: Schema.String, postId: Schema.String })
    )(body);
    const post = posts.find((each) => each.postId === request.postId);
    if (post === undefined) {
      throw new RefusedError(`No post ${request.postId}.`);
    }
    post.content = request.content;
    return {};
  },
};
