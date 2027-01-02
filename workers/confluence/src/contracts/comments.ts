// Comments: footer comments on a page, and inline comments on a passage of it, as text.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  ContentId,
  cursor,
  Failure,
  Formatting,
  limit,
  NextCursor,
  site,
} from "./shared.ts";

export const Comment = Schema.Struct({
  author_id: Schema.NullOr(Schema.String),
  created: Schema.NullOr(Schema.String),
  formatting: Formatting,
  id: Schema.String,
  text: Schema.String,
});

/** What a list adds to the first comment of a thread: its replies, whether to it or to one another. */
const threadUnder = (children: string) => ({
  replies: Schema.Array(
    Schema.Struct({
      ...Comment.fields,
      in_reply_to: Schema.String.annotate({
        description:
          "The comment it answers: the thread's first one, or another reply.",
      }),
    })
  ).annotate({ description: "Every reply in its thread, oldest first." }),
  replies_complete: Schema.Boolean.annotate({
    description: `false when there may be more replies than these: one call looks for replies to 100 comments at most. Ask for fewer comments with limit, or for those of one with ${children}.`,
  }),
});

export const listComments = defineFunction({
  title: "Read a page's comments",
  description:
    "Lists the footer comments on a Confluence page, as text, each with the replies in its thread.",
  error: Failure,
  id: "confluence::comments::list",
  input: Schema.Struct({ account, cursor, id: ContentId, limit, site }),
  output: Schema.Struct({
    comments: Schema.Array(
      Schema.Struct({
        ...Comment.fields,
        ...threadUnder("confluence::api::get-footer-comment-children"),
      })
    ),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const CommentText = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(32_000)
).annotate({ description: "Plain text; blank lines part paragraphs." });

const Resolution = Schema.Literals([
  "open",
  "reopened",
  "resolved",
  "dangling",
]);

/** An inline comment: a footer comment's fields, the passage it is on, and whether it is resolved. */
export const InlineComment = Schema.Struct({
  author_id: Schema.NullOr(Schema.String),
  created: Schema.NullOr(Schema.String),
  formatting: Formatting,
  id: Schema.String,
  resolution: Schema.NullOr(Resolution).annotate({
    description:
      "open, reopened, resolved, or dangling when the passage it was on is gone.",
  }),
  selection: Schema.NullOr(Schema.String).annotate({
    description: "The passage of the page the comment is on, as highlighted.",
  }),
  text: Schema.String,
  version: Schema.NullOr(Schema.Int),
});

export const listInlineComments = defineFunction({
  title: "Read comments on passages",
  description:
    "Lists the inline comments on a Confluence page, each with the passage it highlights, whether it is resolved and the replies in its thread, as text.",
  error: Failure,
  id: "confluence::inline-comments::list",
  input: Schema.Struct({
    account,
    cursor,
    id: ContentId,
    limit,
    resolution: Schema.optionalKey(
      Schema.Array(Resolution).annotate({
        description: "Only comments in these states; all without it.",
      })
    ),
    site,
  }),
  output: Schema.Struct({
    comments: Schema.Array(
      Schema.Struct({
        ...InlineComment.fields,
        ...threadUnder("confluence::api::get-inline-comment-children"),
      })
    ),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});
