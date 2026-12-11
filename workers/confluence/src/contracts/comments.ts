// Comments: footer comments on a page, and inline comments on a passage of it, as text.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  ContentId,
  cursor,
  Failure,
  limit,
  NextCursor,
  site,
} from "./shared.ts";

export const Comment = Schema.Struct({
  author_id: Schema.NullOr(Schema.String),
  created: Schema.NullOr(Schema.String),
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

export const createComment = defineFunction({
  description:
    "Adds a footer comment to a Confluence page, in the person's name.",
  error: Failure,
  id: "confluence::comments::create",
  input: Schema.Struct({
    account,
    id: ContentId.annotate({ description: "The page's id." }),
    site,
    text: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(32_000)
    ).annotate({ description: "Plain text; blank lines part paragraphs." }),
  }),
  output: Comment,
});

const CommentText = Schema.String.check(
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

export const createInlineComment = defineFunction({
  description:
    "Adds an inline comment to a passage of a Confluence page, in the person's name. Name the passage by its words; when they occur more than once, say which occurrence.",
  error: Failure,
  id: "confluence::inline-comments::create",
  input: Schema.Struct({
    account,
    id: ContentId.annotate({ description: "The page's id." }),
    occurrence: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description:
          "Which occurrence of selection to comment on, counting from 1; the first without it.",
      })
    ),
    selection: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(2000)
    ).annotate({
      description: "The words on the page to comment on, as the page reads.",
    }),
    site,
    text: CommentText,
  }),
  output: InlineComment,
});

export const resolveInlineComment = defineFunction({
  description:
    "Resolves an inline comment on a Confluence page, or reopens it, keeping what it says.",
  error: Failure,
  id: "confluence::inline-comments::resolve",
  input: Schema.Struct({
    account,
    comment_id: ContentId.annotate({ description: "The comment's id." }),
    resolved: Schema.Boolean.annotate({
      description: "true resolves it; false reopens it.",
    }),
    site,
  }),
  output: InlineComment,
});
