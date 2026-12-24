// Comments on an issue: list, add, change, delete. Their text never goes on the wide event.
import { fromAdf } from "atlassian";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  sameReaders,
  visibilityFields,
  visibleTo,
  WhoSees,
} from "./comment-visibility.ts";
import {
  createComment,
  deleteComment,
  listComments,
  updateComment,
} from "./contracts.ts";
import type { Comment } from "./contracts.ts";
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
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { issue: input.key });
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
    const at = yield* siteOf(input, { comment: input.id, issue: input.key });
    const where = below(at.issue(input.key), "/comment/{id}", { id: input.id });
    const readers = yield* sameReaders(
      at.send({ method: "GET", ...where }).pipe(service.as(WhoSees)),
      input.visible_to
    );
    const changed = yield* at
      .send({
        body: { body: textToAdf(input.text), ...readers },
        method: "PUT",
        ...where,
      })
      .pipe(service.as(RawComment));
    return commentOf(changed);
  })
);

export const deleteCommentLive = implement(deleteComment, (input) =>
  Effect.gen(function* deleteCommentHandler() {
    const at = yield* siteOf(input, { comment: input.id, issue: input.key });
    yield* at.send({
      method: "DELETE",
      ...below(at.issue(input.key), "/comment/{id}", { id: input.id }),
    });
    return { id: input.id };
  })
);
