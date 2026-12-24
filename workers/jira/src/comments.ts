// Comments on an issue: list, add, change, delete. Their text never goes on the wide event.
import { fromAdf } from "atlassian";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  sameReaders,
  unread,
  visibilityFields,
  visibleTo,
} from "./comment-visibility.ts";
import {
  createComment,
  deleteComment,
  listComments,
  updateComment,
} from "./contracts.ts";
import type { Comment } from "./contracts.ts";
import {
  createCommentAsked,
  deleteCommentAsked,
  updateCommentAsked,
} from "./contracts/asked.ts";
import { personOf, User } from "./jira-shapes.ts";
import { textToAdf } from "./rich-text.ts";
import { service } from "./service.ts";
import { below, pageOf, siteOf } from "./site.ts";

const RawComment = Schema.Struct({
  author: Schema.optionalKey(User),
  body: Schema.optionalKey(Schema.Unknown),
  created: Schema.String,
  id: Schema.String,
  updated: Schema.String,
  ...visibilityFields,
});
/** What a change needs of the comment there is: its text, and who sees it. */
const Before = Schema.Struct({
  body: Schema.optionalKey(Schema.Unknown),
  ...visibilityFields,
});

const commentOf = (raw: typeof RawComment.Type): Comment => ({
  author: personOf(raw.author),
  created: raw.created,
  id: raw.id,
  text: fromAdf(raw.body) ?? "",
  updated: raw.updated,
  ...visibleTo(raw),
});

export const listCommentsLive = implement(listComments, (input) =>
  Effect.gen(function* listCommentsHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { issue: input.key });
    const startAt = input.start_at ?? 0;
    const page = yield* at
      .send({
        method: "GET",
        ...below(at.issue(input.key), "/comment"),
        query: {
          maxResults: yield* pageOf(input.limit),
          orderBy: "-created",
          startAt,
        },
      })
      .pipe(
        service.as(
          Schema.Struct({
            comments: Schema.Array(RawComment),
            total: Schema.optionalKey(Schema.Int),
          })
        )
      );
    const next = startAt + page.comments.length;
    log.set({ jira: { comments: page.comments.length } });
    return {
      comments: page.comments.map(commentOf),
      next_start_at:
        page.comments.length > 0 && next < (page.total ?? 0) ? next : null,
    };
  })
);

export const createCommentLive = implement(createComment, (input) =>
  Effect.gen(function* createCommentHandler() {
    yield* requirePersonApproval(createComment);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { issue: input.key });
    yield* createCommentAsked.heldTo(input, at);
    const created = yield* at
      .send({
        body: { body: textToAdf(input.text) },
        method: "POST",
        ...below(at.issue(input.key), "/comment"),
      })
      .pipe(service.as(RawComment));
    log.set({ jira: { comment: created.id } });
    return commentOf(created);
  })
);

export const updateCommentLive = implement(updateComment, (input) =>
  Effect.gen(function* updateCommentHandler() {
    yield* requirePersonApproval(updateComment);
    const at = yield* siteOf(input, { comment: input.id, issue: input.key });
    const where = below(at.issue(input.key), "/comment/{id}", { id: input.id });
    // Read before it is held to what the person approved: what goes back is no newer than that.
    const there = yield* at.send({ method: "GET", ...where }).pipe(
      service.as(Before),
      Effect.tap(() => updateCommentAsked.heldTo(input, at)),
      Effect.mapError(unread)
    );
    const changed = yield* at
      .send({
        body: { body: textToAdf(input.text), ...sameReaders(there) },
        method: "PUT",
        ...where,
      })
      .pipe(service.as(RawComment));
    return {
      ...commentOf(changed),
      before: { text: fromAdf(there.body) ?? "" },
    };
  })
);

export const deleteCommentLive = implement(deleteComment, (input) =>
  Effect.gen(function* deleteCommentHandler() {
    yield* requirePersonApproval(deleteComment);
    const at = yield* siteOf(input, { comment: input.id, issue: input.key });
    yield* deleteCommentAsked.heldTo(input, at);
    yield* at.send({
      method: "DELETE",
      ...below(at.issue(input.key), "/comment/{id}", { id: input.id }),
    });
    return { id: input.id };
  })
);
