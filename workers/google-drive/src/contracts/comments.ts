// Comments on a file and the replies under them.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Deleted,
  Failure,
  FileId,
  Id,
  NextPage,
  PageInput,
  Person,
  RFC3339,
} from "./common.ts";

const Action = Schema.Literals(["resolve", "reopen"]);

export const Reply = Schema.Struct({
  action: Schema.NullOr(Action).annotate({
    description: "When the reply resolved or reopened the comment.",
  }),
  author: Person,
  content: Schema.String,
  created_at: Schema.String,
  deleted: Schema.Boolean,
  id: Schema.String,
  modified_at: Schema.String,
});

export const Comment = Schema.Struct({
  author: Person,
  content: Schema.String,
  created_at: Schema.String,
  deleted: Schema.Boolean,
  id: Schema.String,
  modified_at: Schema.String,
  quoted: Schema.NullOr(Schema.String).annotate({
    description: "The part of the file the comment is about, as text.",
  }),
  replies: Schema.Array(Reply),
  resolved: Schema.Boolean,
});

const IncludeDeleted = Schema.optionalKey(
  Schema.Boolean.annotate({
    description: "Also deleted ones, without their words.",
  })
);

export const listComments = defineFunction({
  ...reads,
  description:
    "Lists the comments on a file of a Google Drive account, with their replies.",
  error: Failure,
  id: "google-drive::comments::list",
  input: Schema.Struct({
    account,
    file_id: FileId,
    include_deleted: IncludeDeleted,
    since: Schema.optionalKey(
      RFC3339.annotate({ description: "Only comments changed since then." })
    ),
    ...PageInput(100, "20"),
  }),
  output: Schema.Struct({
    comments: Schema.Array(Comment),
    next_page_token: NextPage,
  }),
});

export const getComment = defineFunction({
  ...reads,
  description: "Reads one comment on a file, with its replies.",
  error: Failure,
  id: "google-drive::comments::get",
  input: Schema.Struct({
    account,
    file_id: FileId,
    id: Id,
    include_deleted: IncludeDeleted,
  }),
  output: Comment,
});

export const createComment = defineFunction({
  ...writes,
  description:
    "Comments on a file of a Google Drive account. People it mentions as +email are notified by Drive.",
  error: Failure,
  id: "google-drive::comments::create",
  input: Schema.Struct({
    account,
    content: Schema.NonEmptyString,
    file_id: FileId,
    quoted: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Text of the file the comment is about; Drive shows it with the comment but does not anchor it.",
      })
    ),
  }),
  output: Comment,
});

export const updateComment = defineFunction({
  ...writes,
  description: "Changes the words of a comment on a file.",
  error: Failure,
  id: "google-drive::comments::update",
  input: Schema.Struct({
    account,
    content: Schema.NonEmptyString,
    file_id: FileId,
    id: Id,
  }),
  output: Comment,
});

export const deleteComment = defineFunction({
  ...writes,
  description: "Deletes a comment on a file, with its replies.",
  error: Failure,
  id: "google-drive::comments::delete",
  input: Schema.Struct({ account, file_id: FileId, id: Id }),
  output: Deleted,
});

const OnComment = { account, comment_id: Id, file_id: FileId };

export const listReplies = defineFunction({
  ...reads,
  description: "Lists the replies to a comment on a file.",
  error: Failure,
  id: "google-drive::replies::list",
  input: Schema.Struct({
    ...OnComment,
    include_deleted: IncludeDeleted,
    ...PageInput(100, "20"),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    replies: Schema.Array(Reply),
  }),
});

export const getReply = defineFunction({
  ...reads,
  description: "Reads one reply to a comment on a file.",
  error: Failure,
  id: "google-drive::replies::get",
  input: Schema.Struct({
    ...OnComment,
    id: Id,
    include_deleted: IncludeDeleted,
  }),
  output: Reply,
});

export const createReply = defineFunction({
  ...writes,
  description:
    "Replies to a comment on a file, and can resolve or reopen it. Needs content, action or both.",
  error: Failure,
  id: "google-drive::replies::create",
  input: Schema.Struct({
    ...OnComment,
    action: Schema.optionalKey(Action),
    content: Schema.optionalKey(Schema.NonEmptyString),
  }).check(
    Schema.makeFilter((reply) =>
      reply.action === undefined && reply.content === undefined
        ? "Give content, action or both."
        : undefined
    )
  ),
  output: Reply,
});

export const updateReply = defineFunction({
  ...writes,
  description: "Changes the words of a reply to a comment.",
  error: Failure,
  id: "google-drive::replies::update",
  input: Schema.Struct({
    ...OnComment,
    content: Schema.NonEmptyString,
    id: Id,
  }),
  output: Reply,
});

export const deleteReply = defineFunction({
  ...writes,
  description: "Deletes a reply to a comment.",
  error: Failure,
  id: "google-drive::replies::delete",
  input: Schema.Struct({ ...OnComment, id: Id }),
  output: Deleted,
});
