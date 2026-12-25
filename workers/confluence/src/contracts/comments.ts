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

export const listComments = defineFunction({
  description: "Lists the footer comments on a Confluence page, as text.",
  error: Failure,
  id: "confluence::comments::list",
  input: Schema.Struct({ account, cursor, id: ContentId, limit, site }),
  output: Schema.Struct({
    comments: Schema.Array(Comment),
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
  description:
    "Lists the inline comments on a Confluence page, each with the passage it highlights and whether it is resolved, as text.",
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
    comments: Schema.Array(InlineComment),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});
