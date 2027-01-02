// Comments on an issue: list, add, change, delete. Their text never goes on the wide event.
import { fromAdf, NotWhatWasApproved, textsAt } from "atlassian";
import { given, ServiceRefused } from "connect/service";
import { Effect, Equal, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  isRestricted,
  sameReaders,
  visibilityFields,
  visibleTo,
} from "./comment-visibility.ts";
import {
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
import { textToAdf } from "./rich-text.ts";
import { service } from "./service.ts";
import { below, pageOf, siteOf } from "./site.ts";
import { unread } from "./unread.ts";
import { GOES_TO_DESK } from "./visibility.ts";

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

const creating = (input: typeof createComment.input.Type) =>
  Effect.gen(function* createCommentHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { issue: input.key });
    yield* createCommentAsked.heldTo(input, at).pipe(
      Effect.mapError((failure) =>
        // The call says that everyone who sees the issue reads it: otherwise it is a request.
        failure instanceof NotWhatWasApproved &&
        failure.what === "names.seenBy" &&
        failure.reason === "reads_otherwise"
          ? new CommentNotAdded({ reason: GOES_TO_DESK })
          : failure
      )
    );
    const created = yield* at
      .send({
        body: { body: textToAdf(input.text) },
        method: "POST",
        ...below(at.issue(input.key), "/comment"),
      })
      .pipe(service.as(RawComment));
    log.set({ jira: { comment: created.id } });
    return commentOf(created);
  });

export const createCommentLive = implement(createComment, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(createComment);
    return yield* creating(input);
  })
);

const updating = (input: typeof updateComment.input.Type) =>
  Effect.gen(function* updateCommentHandler() {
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
  });

export const updateCommentLive = implement(updateComment, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(updateComment);
    return yield* updating(input);
  })
);

const deleting = (input: typeof deleteComment.input.Type) =>
  Effect.gen(function* deleteCommentHandler() {
    const at = yield* siteOf(input, { comment: input.id, issue: input.key });
    yield* deleteCommentAsked.heldTo(input, at);
    yield* at.send({
      method: "DELETE",
      ...below(at.issue(input.key), "/comment/{id}", { id: input.id }),
    });
    return { id: input.id };
  });

export const deleteCommentLive = implement(deleteComment, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(deleteComment);
    return yield* deleting(input);
  })
);

/** What each does after its approval, for the person's own click on a page (items/change.ts). */
export const acts = { create: creating, delete: deleting, update: updating };
