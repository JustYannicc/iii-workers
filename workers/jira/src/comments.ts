// Comments on an issue: list, add, change, delete. Their text never goes on the wide event.
import { fromAdf, looked, NotWhatWasApproved, textsAt } from "atlassian";
import { given, ServiceRefused } from "connect/service";
import { Effect, Equal, Option, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  INTERNAL_NOTE,
  isRestricted,
  sameReaders,
  visibilityFields,
  visibleTo,
} from "./comment-visibility.ts";
import {
  CommentMayBePublic,
  CommentNotAdded,
  CommentNotChanged,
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
import { keepsWhatIsThere } from "./keep.ts";
import { isRequest } from "./names/issues.ts";
import type { Site } from "./names/reads.ts";
import { textToAdf } from "./rich-text.ts";
import { service } from "./service.ts";
import { below, pageOf, siteOf } from "./site.ts";
import { unread } from "./unread.ts";
import { SAY_INTERNAL } from "./visibility.ts";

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
  body: Schema.optionalKey(Schema.Json),
  ...visibilityFields,
});

/** Jira's status for a change it does not take as it is written. */
const NOT_TAKEN = 400;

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

/**
 * Holds a new comment to what the person approved, and to who reads it: a service desk's request is told
 * by `internal`, so that nothing goes to a customer by accident, and any other issue has no internal note.
 */
const heldToReaders = (input: typeof createComment.input.Type, at: Site) =>
  Effect.gen(function* holdToReaders() {
    const { internal: isInternal } = input;
    yield* createCommentAsked.heldTo(input, at).pipe(
      Effect.mapError((failure) =>
        // All it can say without `internal` is that no customer does.
        failure instanceof NotWhatWasApproved &&
        failure.what === "names.seenBy" &&
        failure.reason === "reads_otherwise"
          ? new CommentNotAdded({ reason: SAY_INTERNAL })
          : failure
      )
    );
    if (isInternal === undefined) {
      return;
    }
    const request = Option.getOrUndefined(
      yield* looked(isRequest(at, input.key))
    );
    if (request !== true) {
      return yield* new CommentNotAdded({
        reason:
          request === false
            ? "internal is only for a service desk's request, and everyone who sees this issue reads its comments. Leave it out, and say so in names.seenBy"
            : "Jira does not say whether this is a service desk's request, so nobody can tell who would read it. The person can write it in Jira",
      });
    }
  });

export const createCommentLive = implement(createComment, (input) =>
  Effect.gen(function* createCommentHandler() {
    yield* requirePersonApproval(createComment);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { issue: input.key });
    yield* heldToReaders(input, at);
    const { internal: isInternal } = input;
    const created = yield* at
      .send({
        body: {
          body: textToAdf(input.text),
          ...(isInternal === true && { properties: [INTERNAL_NOTE] }),
        },
        method: "POST",
        ...below(at.issue(input.key), "/comment"),
      })
      .pipe(service.as(RawComment));
    log.set({ jira: { comment: created.id } });
    if (isInternal === true && created.jsdPublic !== false) {
      return yield* new CommentMayBePublic({ id: created.id });
    }
    return commentOf(created);
  })
);

export const updateCommentLive = implement(updateComment, (input) =>
  Effect.gen(function* updateCommentHandler() {
    yield* requirePersonApproval(updateComment);
    const at = yield* siteOf(input, { comment: input.id, issue: input.key });
    const where = below(at.issue(input.key), "/comment/{id}", { id: input.id });
    const notRead = unread(
      "comment",
      (reason) => new CommentNotChanged({ reason })
    );
    const look = at
      .send({ method: "GET", ...where })
      .pipe(service.as(Before), Effect.mapError(notRead));
    // Read before it is held to what the person approved: what goes back is no newer than that.
    const there = yield* look.pipe(
      Effect.tap(() =>
        updateCommentAsked.heldTo(input, at).pipe(Effect.mapError(notRead))
      )
    );
    // And once more: a picture somebody swapped meanwhile reads the same in names.text.
    const last = yield* look;
    if (!Equal.equals(there, last)) {
      return yield* new CommentNotChanged({
        reason:
          "Somebody changed the comment while this call looked at it, so it was not changed. Read it again and ask with what it says now.",
      });
    }
    const { text = "", text_adf } = input;
    const gone = yield* keepsWhatIsThere(
      "text",
      there.body,
      text_adf ?? text,
      textsAt(input.names, "dropped")
    );
    const changed = yield* at
      .send({
        body: {
          body: text_adf ?? textToAdf(text),
          ...sameReaders(there),
        },
        method: "PUT",
        ...where,
      })
      .pipe(
        Effect.mapError((failure) =>
          isRestricted(there) &&
          failure instanceof ServiceRefused &&
          failure.status === NOT_TAKEN
            ? new CommentNotChanged({
                reason:
                  "Jira did not take the change (HTTP 400), so the comment is as it was. Only a role or group can see it, and that was sent along unchanged. Jira does not say here what it refused: for a reply it can be just that, since a reply takes who sees it from the comment it answers. The person can change it in Jira.",
              })
            : failure
        ),
        service.as(RawComment)
      );
    return {
      ...commentOf(changed),
      ...gone,
      before: {
        text: fromAdf(there.body) ?? "",
        ...given({ text_adf: there.body }),
      },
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
