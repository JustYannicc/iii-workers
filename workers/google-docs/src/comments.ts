/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The contracts that read a document's comments and suggestions. What changes them asks first:
// comment-asks.ts and suggesting.ts.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { toolFailures } from "connect/tool-contract";
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { account, documentId, Failure, TabNotFound } from "./fields.ts";

export const Post = Schema.Struct({
  action: Schema.NullOr(Schema.String).annotate({
    description: "RESOLVE, REOPEN, ACCEPT or REJECT when the post did that.",
  }),
  assignee_email: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String).annotate({
    description: "The author's name, as Google shows it; null when anonymous.",
  }),
  author_is_me: Schema.Boolean.annotate({
    description: "Posted by the account asking.",
  }),
  content: Schema.String,
  created_at: Schema.NullOr(Schema.String),
  deleted: Schema.Boolean,
  post_id: Schema.String,
  updated_at: Schema.NullOr(Schema.String),
});
export type Post = typeof Post.Type;

const repliesCut = Schema.Boolean.annotate({
  description:
    "The thread alone was larger than one answer carries, so its last replies were left out.",
});

export const CommentThread = Schema.Struct({
  comment_id: Schema.String,
  head: Schema.NullOr(Post),
  quote: Schema.NullOr(Schema.String).annotate({
    description: "The text the comment was made on, as it was then.",
  }),
  ranges: Schema.Array(
    Schema.Struct({
      end_index: Schema.Int,
      segment_id: Schema.NullOr(Schema.String),
      start_index: Schema.Int,
      tab_id: Schema.NullOr(Schema.String),
    })
  ).annotate({ description: "Where in the document the comment is now." }),
  replies: Schema.Array(Post),
  replies_cut: repliesCut,
  status: Schema.String.annotate({ description: "OPEN or RESOLVED." }),
});

export const SuggestionThread = Schema.Struct({
  head: Schema.NullOr(Post),
  replies: Schema.Array(Post),
  replies_cut: repliesCut,
  status: Schema.String.annotate({
    description: "OPEN, ACCEPTED or REJECTED.",
  }),
  suggestion_id: Schema.String,
  summary: Schema.String.annotate({
    description: "What the suggestion changes, in words; may be empty.",
  }),
});

const cut = Schema.Boolean.annotate({
  description:
    "There were more threads than one answer carries (the getMaxChars setting); pass next as after for the rest.",
});

const after = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Read on after this thread: the next of the answer before. Threads come oldest first, so resolving, deleting or adding threads between pages skips or repeats none.",
  })
);

const next = Schema.NullOr(Schema.String).annotate({
  description: "Pass as after to read on; null when every thread was answered.",
});

export const listComments = defineFunction({
  title: "Read a document's comments",
  ...reads,
  description:
    "Reads the comments of a Google Doc with their replies, who wrote them, whether they are resolved, and the ranges they are on, as the comments panel shows them.",
  error: Schema.Union([Failure, ...toolFailures, TabNotFound]),
  id: "google-docs::comments::list",
  input: Schema.Struct({
    account,
    document_id: documentId,
    after,
    status: Schema.optionalKey(
      Schema.Literals(["OPEN", "RESOLVED"]).annotate({
        description: "Only these; every comment when left out.",
      })
    ),
    tab_id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Only comments on this tab, and those whose text was deleted, which are on no tab any more.",
      })
    ),
  }),
  output: Schema.Struct({
    comments: Schema.Array(CommentThread),
    cut,
    next,
    revision_id: Schema.NullOr(Schema.String),
    title: Schema.String.annotate({
      description: "The document's title, which a call about a thread names.",
    }),
  }),
});

export const listSuggestions = defineFunction({
  title: "Read suggested edits",
  ...reads,
  description:
    "Reads the suggested edits of a Google Doc, what each changes and its replies, to accept or reject them.",
  error: Schema.Union([Failure, ...toolFailures, TabNotFound]),
  id: "google-docs::suggestions::list",
  input: Schema.Struct({
    account,
    document_id: documentId,
    after,
    status: Schema.optionalKey(
      Schema.Literals(["OPEN", "ACCEPTED", "REJECTED"]).annotate({
        description: "Only these; every suggestion when left out.",
      })
    ),
  }),
  output: Schema.Struct({
    cut,
    next,
    revision_id: Schema.NullOr(Schema.String),
    title: Schema.String.annotate({
      description: "The document's title, which a call about a thread names.",
    }),
    suggestions: Schema.Array(SuggestionThread),
  }),
});
