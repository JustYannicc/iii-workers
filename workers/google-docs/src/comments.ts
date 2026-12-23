/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The contracts of comments and suggestions: reading the threads, commenting on a range,
// replying, resolving, assigning, and accepting or rejecting what others suggested.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import {
  account,
  documentId,
  Edited,
  editedFields,
  Failure,
  oneThread,
  rangeChecked,
  rangeFields,
  requiredRevisionId,
  segmentId,
  tabId,
  TabNotFound,
  threadFields,
} from "./fields.ts";

const thread = {
  account,
  document_id: documentId,
  required_revision_id: requiredRevisionId,
};

/** Google's limit is 2048 bytes of UTF-8, which a script other than Latin reaches sooner. */
const utf8 = (most: number) =>
  Schema.makeFilter(
    (text: string) =>
      new TextEncoder().encode(text).length <= most ||
      `longer than ${most} bytes of UTF-8`
  );

const content = Schema.String.check(Schema.isMinLength(1), utf8(2048));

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
  ...reads,
  description:
    "Reads the comments of a Google Doc with their replies, who wrote them, whether they are resolved, and the ranges they are on, as the comments panel shows them.",
  error: Schema.Union([Failure, TabNotFound]),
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
  }),
});

export const listSuggestions = defineFunction({
  ...reads,
  description:
    "Reads the suggested edits of a Google Doc, what each changes and its replies, to accept or reject them.",
  error: Schema.Union([Failure, TabNotFound]),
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
    suggestions: Schema.Array(SuggestionThread),
  }),
});

const assignee = Schema.optionalKey(
  Schema.String.check(
    Schema.isPattern(/^[^@\s]+@[^@\s]+$/u),
    utf8(2048)
  ).annotate({
    description:
      "Assign the comment to this person, who is notified. On a reply, Google refuses it unless the comment was assigned when it was made.",
  })
);

export const createComment = defineFunction({
  ...writes,
  description:
    "Comments on a range of a Google Doc, as Insert > Comment does, optionally assigning it to someone.",
  error: Failure,
  id: "google-docs::comments::create",
  input: Schema.Struct({
    ...thread,
    ...rangeFields,
    assignee_email: assignee,
    content,
    segment_id: segmentId,
    tab_id: tabId,
  }).check(rangeChecked),
  output: Schema.Struct({ ...editedFields, comment_id: Schema.String }),
});

export const replyComment = defineFunction({
  ...writes,
  description:
    "Replies to a comment or a suggestion of a Google Doc. With action RESOLVE or REOPEN it resolves or reopens the comment, with or without words.",
  error: Failure,
  id: "google-docs::comments::reply",
  input: Schema.Struct({
    ...thread,
    ...threadFields,
    action: Schema.optionalKey(Schema.Literals(["RESOLVE", "REOPEN"])),
    assignee_email: assignee,
    content: Schema.optionalKey(content),
  }).check(
    oneThread,
    Schema.makeFilter(
      (input: { readonly content?: string; readonly action?: string }) =>
        input.content !== undefined ||
        input.action !== undefined ||
        "give content, action, or both"
    ),
    // Google refuses an assignee on a suggestion, or with a resolve or reopen.
    Schema.makeFilter(
      (input: {
        readonly assignee_email?: string;
        readonly action?: string;
        readonly suggestion_id?: string;
      }) =>
        input.assignee_email === undefined ||
        (input.action === undefined && input.suggestion_id === undefined) || {
          issue:
            "assignee_email goes with a reply to a comment that changes nothing else",
          path: ["assignee_email"],
        }
    )
  ),
  output: Schema.Struct({ ...editedFields, post_id: Schema.String }),
});

export const updateComment = defineFunction({
  ...writes,
  description:
    "Edits the words of a comment or reply of a Google Doc that the account wrote.",
  error: Failure,
  id: "google-docs::comments::update",
  input: Schema.Struct({
    ...thread,
    ...threadFields,
    content,
    post_id: Schema.String,
  }).check(oneThread),
  output: Edited,
});

export const deleteComment = defineFunction({
  ...writes,
  description:
    "Deletes a comment of a Google Doc with its replies; only its author may.",
  error: Failure,
  id: "google-docs::comments::delete",
  input: Schema.Struct({ ...thread, comment_id: Schema.String }),
  output: Edited,
});

export const deleteReply = defineFunction({
  ...writes,
  description:
    "Deletes one reply to a comment or a suggestion of a Google Doc; only its author may.",
  error: Failure,
  id: "google-docs::comments::delete-reply",
  input: Schema.Struct({
    ...thread,
    ...threadFields,
    post_id: Schema.String,
  }).check(oneThread),
  output: Edited,
});

const suggestionId = Schema.String.annotate({
  description: "From google-docs::suggestions::list.",
});

const CREATE_SUGGESTION = "google-docs::suggestions::create";

/**
 * What can be suggested: the requests this worker's own content and formatting edits send. Not a
 * comment, an assignee or a person's chip, which reach people by themselves, nor deciding on what
 * others suggested.
 */
export const SUGGESTED = [
  "createFootnote",
  "createParagraphBullets",
  "deleteContentRange",
  "deleteParagraphBullets",
  "deleteTableColumn",
  "deleteTableRow",
  "insertDate",
  "insertDropdown",
  "insertInlineImage",
  "insertPageBreak",
  "insertRichLink",
  "insertSectionBreak",
  "insertTable",
  "insertTableColumn",
  "insertTableRow",
  "insertText",
  "mergeTableCells",
  "pinTableHeaderRows",
  "replaceAllText",
  "replaceNamedRangeContent",
  "unmergeTableCells",
  "updateDropdownProperties",
  "updateParagraphStyle",
  "updateTableCellStyle",
  "updateTableRowStyle",
  "updateTextStyle",
] as const;
const suggested: ReadonlySet<string> = new Set(SUGGESTED);

const SuggestedRequest = Schema.Record(Schema.String, Schema.Json).check(
  Schema.makeFilter((request) => {
    const kinds = Object.keys(request);
    return (
      (kinds.length === 1 && kinds.every((kind) => suggested.has(kind))) ||
      `each request has one key, one of ${SUGGESTED.join(", ")}`
    );
  })
);

/** The edits of a suggestion as Google spells them, as google-docs::documents::batch-update takes. */
export const createSuggestion = defineFunction({
  approvalDescribe: describeId({ id: CREATE_SUGGESTION }),
  description:
    "Proposes edits to a Google Doc as suggestions, as in Suggesting mode, for its editors to accept or reject; all or none. Google may email the document's owner, so it runs only after the person approves exactly this call. Requests are Google's own, such as { insertText: { text, location: { index } } }. See developers.google.com/workspace/docs/api/reference/rest/v1/documents/request.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id: CREATE_SUGGESTION,
  input: Schema.Struct({
    ...thread,
    requests: Schema.Array(SuggestedRequest)
      .check(Schema.isMinLength(1))
      .annotate({
        description: `Google's requests, each with one key, one of ${SUGGESTED.join(", ")}.`,
      }),
  }),
  onBehalf: "sends",
  output: Edited,
});

/** What the person approving a suggestion reads. It changes nothing. */
export const describeSuggestion = describeContract(createSuggestion);

export const acceptSuggestion = defineFunction({
  ...writes,
  description:
    "Accepts a suggested edit of a Google Doc, as the tick on the suggestion does; it needs edit access.",
  error: Failure,
  id: "google-docs::suggestions::accept",
  input: Schema.Struct({ ...thread, suggestion_id: suggestionId }),
  output: Edited,
});

export const rejectSuggestion = defineFunction({
  ...writes,
  description:
    "Rejects a suggested edit of a Google Doc, as the cross on it does.",
  error: Failure,
  id: "google-docs::suggestions::reject",
  input: Schema.Struct({ ...thread, suggestion_id: suggestionId }),
  output: Edited,
});

export const deleteSuggestion = defineFunction({
  ...writes,
  description:
    "Withdraws a suggestion of a Google Doc that the account made itself.",
  error: Failure,
  id: "google-docs::suggestions::delete",
  input: Schema.Struct({ ...thread, suggestion_id: suggestionId }),
  output: Edited,
});
