import { given } from "connect/service";
// Comments and replies. Drive answers them only with the fields asked for, so each request names
// them. Their words never go on the wide event.
import { Effect, Schema } from "effect";
import { heldTo } from "google-suite/asking";
import { begins } from "google-suite/words";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { theFileNow } from "./as-read.ts";
import {
  createComment,
  createReply,
  deleteComment,
  deleteReply,
  getComment,
  getReply,
  listComments,
  listReplies,
  updateComment,
  updateReply,
} from "./contracts.ts";
import { ask, at, note, person, User } from "./drive.ts";
import type { At } from "./drive.ts";
import {
  listCommentsByTools,
  getCommentByTools,
  listRepliesByTools,
  getReplyByTools,
} from "./tool-comments.ts";
import { onDrive } from "./tools.ts";

// https://developers.google.com/workspace/drive/api/reference/rest/v3/replies#Reply
const REPLY_FIELDS =
  "id,author,content,createdTime,modifiedTime,action,deleted";
const GoogleReply = Schema.Struct({
  action: Schema.optionalKey(Schema.String),
  author: Schema.optionalKey(User),
  content: Schema.optionalKey(Schema.String),
  createdTime: Schema.String,
  deleted: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  modifiedTime: Schema.optionalKey(Schema.String),
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/comments#Comment
const COMMENT_FIELDS = `id,author,content,createdTime,modifiedTime,resolved,deleted,quotedFileContent,replies(${REPLY_FIELDS})`;
const GoogleComment = Schema.Struct({
  author: Schema.optionalKey(User),
  content: Schema.optionalKey(Schema.String),
  createdTime: Schema.String,
  deleted: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  modifiedTime: Schema.optionalKey(Schema.String),
  quotedFileContent: Schema.optionalKey(
    Schema.Struct({ value: Schema.optionalKey(Schema.String) })
  ),
  replies: Schema.optionalKey(Schema.Array(GoogleReply)),
  resolved: Schema.optionalKey(Schema.Boolean),
});

const actionOf = (action: string | undefined) => {
  if (action === "resolve") {
    return "resolve" as const;
  }
  return action === "reopen" ? ("reopen" as const) : null;
};

const reply = (found: typeof GoogleReply.Type) => ({
  action: actionOf(found.action),
  author: person(found.author ?? {}),
  content: found.content ?? "",
  created_at: found.createdTime,
  deleted: found.deleted ?? false,
  id: found.id,
  modified_at: found.modifiedTime ?? found.createdTime,
});

const comment = (found: typeof GoogleComment.Type) => ({
  author: person(found.author ?? {}),
  content: found.content ?? "",
  created_at: found.createdTime,
  deleted: found.deleted ?? false,
  id: found.id,
  modified_at: found.modifiedTime ?? found.createdTime,
  quoted: found.quotedFileContent?.value ?? null,
  replies: (found.replies ?? []).map(reply),
  resolved: found.resolved ?? false,
});

const comments = (fileId: string, id?: string) =>
  at(
    id === undefined
      ? "files/{fileId}/comments"
      : "files/{fileId}/comments/{id}",
    { fileId, id }
  );

const oneComment = (
  input: { readonly account?: string; readonly file_id: string },
  request: {
    method: "GET" | "POST" | "PATCH";
    path: string;
    params?: At["params"];
    body?: unknown;
    query?: Readonly<Record<string, string | boolean | undefined>>;
  }
) =>
  ask(GoogleComment, {
    account: input.account,
    ...request,
    query: { ...request.query, fields: COMMENT_FIELDS },
  }).pipe(
    Effect.tap((found) =>
      note({
        comment: {
          file_id: input.file_id,
          id: found.id,
          replies: found.replies?.length ?? 0,
        },
      })
    ),
    Effect.map(comment)
  );

// https://developers.google.com/workspace/drive/api/reference/rest/v3/comments/list
export const listCommentsLive = implement(listComments, (input) =>
  ask(
    Schema.Struct({
      comments: Schema.optionalKey(Schema.Array(GoogleComment)),
      nextPageToken: Schema.optionalKey(Schema.String),
    }),
    {
      account: input.account,
      method: "GET",
      ...comments(input.file_id),
      query: {
        fields: `nextPageToken,comments(${COMMENT_FIELDS})`,
        includeDeleted: input.include_deleted,
        pageSize: input.limit,
        pageToken: input.page_token,
        startModifiedTime: input.since,
      },
    }
  )
    .pipe(
      Effect.tap((page) =>
        note({
          comments: {
            count: page.comments?.length ?? 0,
            file_id: input.file_id,
          },
        })
      ),
      Effect.map((page) => ({
        comments: (page.comments ?? []).map(comment),
        next_page_token: page.nextPageToken ?? null,
      }))
    )
    .pipe(onDrive(input.account, () => listCommentsByTools(input)))
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/comments/get
export const getCommentLive = implement(getComment, (input) =>
  oneComment(input, {
    method: "GET",
    ...comments(input.file_id, input.id),
    query: { includeDeleted: input.include_deleted },
  }).pipe(onDrive(input.account, () => getCommentByTools(input)))
);

interface Named {
  readonly account?: string;
  readonly file_id: string;
  readonly file_name: string;
  readonly mime_type: string;
}

/** The comment a call names, once the file is what the person read. */
const theCommentNow = Effect.fnUntraced(function* theCommentNow(
  input: Named,
  id: string
) {
  yield* theFileNow(input);
  return yield* oneComment(input, {
    method: "GET",
    ...comments(input.file_id, id),
  });
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/comments/create
export const createCommentLive = implement(createComment, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(createComment);
    yield* theFileNow(input);
    return yield* oneComment(input, {
      body: given({
        content: input.content,
        quotedFileContent:
          input.quoted === undefined
            ? undefined
            : { mimeType: "text/plain", value: input.quoted },
      }),
      method: "POST",
      ...comments(input.file_id),
    });
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/comments/update
export const updateCommentLive = implement(updateComment, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(updateComment);
    const now = yield* theCommentNow(input, input.id);
    yield* heldTo(
      "what the comment says now",
      begins(now.content, input.content_now)
    );
    return yield* oneComment(input, {
      body: { content: input.content },
      method: "PATCH",
      ...comments(input.file_id, input.id),
    });
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/comments/delete
export const deleteCommentLive = implement(deleteComment, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(deleteComment);
    const now = yield* theCommentNow(input, input.id);
    yield* heldTo(
      "what the comment says now",
      begins(now.content, input.content_now)
    );
    yield* heldTo(
      "how many replies go with it",
      now.replies.filter((each) => !each.deleted).length === input.replies_now
    );
    return yield* ask(Schema.Unknown, {
      account: input.account,
      method: "DELETE",
      ...comments(input.file_id, input.id),
    }).pipe(
      Effect.tap(() =>
        note({
          comment: { deleted: true, file_id: input.file_id, id: input.id },
        })
      ),
      Effect.as({ id: input.id })
    );
  })
);

const replies = (
  input: { readonly file_id: string; readonly comment_id: string },
  id?: string
) =>
  at(
    id === undefined
      ? "files/{fileId}/comments/{commentId}/replies"
      : "files/{fileId}/comments/{commentId}/replies/{id}",
    { commentId: input.comment_id, fileId: input.file_id, id }
  );

const oneReply = (
  input: {
    readonly account?: string;
    readonly file_id: string;
    readonly comment_id: string;
  },
  request: {
    method: "GET" | "POST" | "PATCH";
    path: string;
    params?: At["params"];
    body?: unknown;
    query?: Readonly<Record<string, string | boolean | undefined>>;
  }
) =>
  ask(GoogleReply, {
    account: input.account,
    ...request,
    query: { ...request.query, fields: REPLY_FIELDS },
  }).pipe(
    Effect.tap((found) =>
      note({
        reply: {
          action: found.action ?? null,
          comment_id: input.comment_id,
          file_id: input.file_id,
          id: found.id,
        },
      })
    ),
    Effect.map(reply)
  );

// https://developers.google.com/workspace/drive/api/reference/rest/v3/replies/list
export const listRepliesLive = implement(listReplies, (input) =>
  ask(
    Schema.Struct({
      nextPageToken: Schema.optionalKey(Schema.String),
      replies: Schema.optionalKey(Schema.Array(GoogleReply)),
    }),
    {
      account: input.account,
      method: "GET",
      ...replies(input),
      query: {
        fields: `nextPageToken,replies(${REPLY_FIELDS})`,
        includeDeleted: input.include_deleted,
        pageSize: input.limit,
        pageToken: input.page_token,
      },
    }
  )
    .pipe(
      Effect.tap((page) =>
        note({
          replies: {
            comment_id: input.comment_id,
            count: page.replies?.length ?? 0,
            file_id: input.file_id,
          },
        })
      ),
      Effect.map((page) => ({
        next_page_token: page.nextPageToken ?? null,
        replies: (page.replies ?? []).map(reply),
      }))
    )
    .pipe(onDrive(input.account, () => listRepliesByTools(input)))
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/replies/get
export const getReplyLive = implement(getReply, (input) =>
  oneReply(input, {
    method: "GET",
    ...replies(input, input.id),
    query: { includeDeleted: input.include_deleted },
  }).pipe(onDrive(input.account, () => getReplyByTools(input)))
);

/** The account's own reply a call names, once it says what the person read. */
const theReplyNow = Effect.fnUntraced(function* theReplyNow(
  input: Named & {
    readonly comment_id: string;
    readonly content_now: string;
    readonly id: string;
  }
) {
  yield* theFileNow(input);
  const now = yield* oneReply(input, {
    method: "GET",
    ...replies(input, input.id),
  });
  yield* heldTo(
    "what the reply says now",
    begins(now.content, input.content_now)
  );
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/replies/create
export const createReplyLive = implement(createReply, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(createReply);
    const now = yield* theCommentNow(input, input.comment_id);
    yield* heldTo(
      "what the comment says",
      begins(now.content, input.comment_text)
    );
    yield* heldTo(
      "who wrote the comment",
      (now.author.email ?? now.author.name) === input.comment_by
    );
    return yield* oneReply(input, {
      body: given({ action: input.action, content: input.content }),
      method: "POST",
      ...replies(input),
    });
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/replies/update
export const updateReplyLive = implement(updateReply, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(updateReply);
    yield* theReplyNow(input);
    return yield* oneReply(input, {
      body: { content: input.content },
      method: "PATCH",
      ...replies(input, input.id),
    });
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/replies/delete
export const deleteReplyLive = implement(deleteReply, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(deleteReply);
    yield* theReplyNow(input);
    return yield* ask(Schema.Unknown, {
      account: input.account,
      method: "DELETE",
      ...replies(input, input.id),
    }).pipe(
      Effect.tap(() =>
        note({
          reply: {
            comment_id: input.comment_id,
            deleted: true,
            file_id: input.file_id,
            id: input.id,
          },
        })
      ),
      Effect.as({ id: input.id })
    );
  })
);
