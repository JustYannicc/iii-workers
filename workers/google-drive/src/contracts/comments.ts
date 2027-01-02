// Comments on a file and the replies under them.
import { Schema } from "effect";
import { reads } from "google-suite";
import { asking } from "google-suite/asking";
import { allNamed, naming } from "google-suite/mentions";
import { knownBy } from "google-suite/words";
import { defineFunction } from "iii-effect/contract";
import { approvalLine, cut, line, nothing, own } from "person-approval/line";

import { fileOf, onFile, start, Who, who } from "./asks.ts";
import {
  account,
  Deleted,
  Failure,
  FileId,
  Id,
  NextPage,
  PageInput,
  ReadFailure,
  whenKnown,
  Person,
  RFC3339,
} from "./common.ts";

const Action = Schema.Literals(["resolve", "reopen"]);

export const ApiReply = Schema.Struct({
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

export const ApiComment = Schema.Struct({
  author: Person,
  content: Schema.String,
  created_at: Schema.String,
  deleted: Schema.Boolean,
  id: Schema.String,
  modified_at: Schema.String,
  quoted: Schema.NullOr(Schema.String).annotate({
    description: "The part of the file the comment is about, as text.",
  }),
  replies: Schema.Array(ApiReply),
  resolved: Schema.Boolean,
});

// Google identifies the author of a post only by name. Approval checks and
// writes keep using the API's stricter author, dates and deletion status.
const post = {
  author: Schema.Struct({
    email: whenKnown(Schema.String, "The author's email address."),
    me: whenKnown(Schema.Boolean, "The author is the account's owner."),
    name: whenKnown(Schema.String, "The author's display name."),
  }),
  content: whenKnown(Schema.String, "The text of the post."),
  created_at: whenKnown(Schema.String, "When the post was created."),
  deleted: whenKnown(Schema.Boolean, "The post was deleted."),
  id: whenKnown(Schema.String, "The post's id."),
  modified_at: whenKnown(Schema.String, "When the post last changed."),
};
export const Reply = Schema.Struct({
  ...post,
  action: whenKnown(Action, "When the reply resolved or reopened the comment."),
});
export const Comment = Schema.Struct({
  ...post,
  quoted: whenKnown(
    Schema.String,
    "The part of the file the comment is about, as text."
  ),
  replies: whenKnown(Schema.Array(Reply), "The replies in this thread."),
  resolved: whenKnown(Schema.Boolean, "The thread is resolved."),
});

const IncludeDeleted = Schema.optionalKey(
  Schema.Boolean.annotate({
    description: "Also deleted ones, without their words.",
  })
);

export const listComments = defineFunction({
  title: "List a file's comments",
  ...reads,
  description:
    "Lists the comments on a file of a Google Drive account, with their replies.",
  error: ReadFailure,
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
  title: "Read a comment",
  ...reads,
  description: "Reads one comment on a file, with its replies.",
  error: ReadFailure,
  id: "google-drive::comments::get",
  input: Schema.Struct({
    account,
    file_id: FileId,
    id: Id,
    include_deleted: IncludeDeleted,
  }),
  output: Comment,
});

/** Words others read, in which every address is named to the person approving them. */
const Words = Schema.NonEmptyString.check(allNamed);

/** Google mails each person as they set it for the file's comments. */
const TOLD = line`People in the file may get an email`;

export const { contract: createComment, describe: describeCreateComment } =
  asking({
    title: "Write a comment",
    description:
      "Comments on a file of a Google Drive account, for everyone who can open it. People it mentions as +email are notified by Drive.",
    error: Failure,
    id: "google-drive::comments::create",
    input: Schema.Struct({
      ...onFile,
      content: Words,
      quoted: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "Text of the file the comment is about; Drive shows it with the comment but does not anchor it.",
        })
      ),
    }),
    line: (input) =>
      approvalLine(
        line`Comment ${cut(input.content)}${naming(input.content)} on ${input.quoted === undefined ? nothing : line`${cut(input.quoted)} in `}${fileOf(input)}. ${TOLD}`,
        { account: input.account }
      ),
    output: ApiComment,
  });

const contentNow = start("What it says now");

export const { contract: updateComment, describe: describeUpdateComment } =
  asking({
    title: "Edit a comment",
    description: "Changes the words of a comment on a file, as its author.",
    error: Failure,
    id: "google-drive::comments::update",
    input: Schema.Struct({
      ...onFile,
      content: Words,
      content_now: contentNow,
      id: Id,
    }),
    line: (input) =>
      approvalLine(
        line`Change the account's own comment ${cut(input.content_now)} on ${fileOf(input)} to say ${cut(input.content)}${naming(input.content)}. ${TOLD}`,
        { account: input.account }
      ),
    output: ApiComment,
  });

export const { contract: deleteComment, describe: describeDeleteComment } =
  asking({
    title: "Delete a comment",
    description:
      "Deletes a comment on a file for good, with everyone's replies to it; only its author may.",
    error: Failure,
    id: "google-drive::comments::delete",
    input: Schema.Struct({
      ...onFile,
      content_now: contentNow,
      id: Id,
      replies_now: Schema.Int.annotate({
        description:
          "How many replies go with it, as google-drive::comments::get lists them, for the person approving the call. Another number is refused.",
      }),
    }),
    line: (input) =>
      knownBy(input.content_now, (text) =>
        approvalLine(
          line`Delete for good, for everyone, the account's own comment ${text}${input.replies_now === 0 ? nothing : line` and the ${input.replies_now === 1 ? line`reply` : line`${input.replies_now} replies`} to it, other people's too,`} on ${fileOf(input)}`,
          { account: input.account }
        )
      ),
    output: Deleted,
  });

const OnComment = { account, comment_id: Id, file_id: FileId };

export const listReplies = defineFunction({
  title: "List replies to a comment",
  ...reads,
  description: "Lists the replies to a comment on a file.",
  error: ReadFailure,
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
  title: "Read a reply",
  ...reads,
  description: "Reads one reply to a comment on a file.",
  error: ReadFailure,
  id: "google-drive::replies::get",
  input: Schema.Struct({
    ...OnComment,
    id: Id,
    include_deleted: IncludeDeleted,
  }),
  output: Reply,
});

/** The comment a reply is to, as the person reads it. */
const toComment = {
  ...onFile,
  comment_by: Who,
  comment_id: Id,
  comment_text: start("The comment's own words"),
};
const comment = (input: {
  readonly comment_by: string | null;
  readonly comment_text: string;
}) =>
  line`the comment by ${who(input.comment_by)}, ${cut(input.comment_text)},`;

export const { contract: createReply, describe: describeCreateReply } = asking({
  title: "Reply to a comment",
  description:
    "Replies to a comment on a file, and can resolve or reopen it. Needs content, action or both.",
  error: Failure,
  id: "google-drive::replies::create",
  input: Schema.Struct({
    ...toComment,
    action: Schema.optionalKey(Action),
    content: Schema.optionalKey(Words),
  }).check(
    Schema.makeFilter((reply) =>
      reply.action === undefined && reply.content === undefined
        ? "Give content, action or both."
        : undefined
    )
  ),
  line: (input) => {
    const file = fileOf(input);
    const on = line`${comment(input)} on ${file}`;
    if (input.content === undefined) {
      return approvalLine(
        line`${input.action === "reopen" ? line`Reopen` : line`Resolve`} ${on}. ${TOLD}`,
        { account: input.account }
      );
    }
    return approvalLine(
      line`Reply ${cut(input.content)}${naming(input.content)} to ${input.action === undefined ? nothing : line`and ${own(input.action)} `}${on}. ${TOLD}`,
      { account: input.account }
    );
  },
  output: ApiReply,
});

export const { contract: updateReply, describe: describeUpdateReply } = asking({
  title: "Edit a reply",
  description: "Changes the words of a reply to a comment, as its author.",
  error: Failure,
  id: "google-drive::replies::update",
  input: Schema.Struct({
    ...onFile,
    comment_id: Id,
    content: Words,
    content_now: contentNow,
    id: Id,
  }),
  line: (input) =>
    approvalLine(
      line`Change the account's own reply ${cut(input.content_now)} on ${fileOf(input)} to say ${cut(input.content)}${naming(input.content)}. ${TOLD}`,
      { account: input.account }
    ),
  output: ApiReply,
});

export const { contract: deleteReply, describe: describeDeleteReply } = asking({
  title: "Delete a reply",
  description: "Deletes a reply to a comment for good; only its author may.",
  error: Failure,
  id: "google-drive::replies::delete",
  input: Schema.Struct({
    ...onFile,
    comment_id: Id,
    content_now: contentNow,
    id: Id,
  }),
  line: (input) =>
    knownBy(input.content_now, (text) =>
      approvalLine(
        line`Delete for good, for everyone, the account's own reply ${text} on ${fileOf(input)}`,
        { account: input.account }
      )
    ),
  output: Deleted,
});
