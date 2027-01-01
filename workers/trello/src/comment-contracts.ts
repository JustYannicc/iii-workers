// The comments on a card: read, added, reworded and deleted, all three changes on the person's approval of
// exactly that call (`onBehalf: "sends"`). Trello lets a person reword only their own.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  refusedBy,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { ChangeFailure, SendFailure } from "./failures.ts";
import {
  account,
  ASKS,
  Done,
  Failure,
  onCard,
  optional,
  HANDS_BACK,
  handsBack,
  seenBy,
} from "./fields.ts";
import { commentLine, rewordCommentLine, showsWhole } from "./lines.ts";
import { By, Comment } from "./shapes.ts";

const author = Schema.NullOr(Schema.String).annotate({
  description:
    "Who wrote it: their full name, or their username when they give none; null when their account is no longer there.",
});

const onComment = {
  ...onCard,
  author: author.annotate({
    description:
      "Who wrote it, exactly as author of trello::comments::list gives it, null included. The person reads it when approving, and nothing changes when it is another.",
  }),
  id: Id.annotate({ description: "The comment, from trello::comments::list." }),
  more_characters: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    "How many characters follow starts_with, as more_characters of trello::comments::list gives it; 0 unless given. The person reads it when approving, and nothing changes when it is another number."
  ),
  starts_with: Schema.NonEmptyString.annotate({
    description:
      "How the comment begins now, exactly as starts_with of trello::comments::list gives it: its first 200 characters, or all of it when it is shorter. The person reads it when approving, and nothing changes when the comment begins otherwise.",
  }),
};

export const listComments = defineFunction({
  description:
    "Reads the comments on a Trello card, the newest first, 50 to a page. A full page may have more comments. Pass next_page as page when available.",
  error: Failure,
  id: "trello::comments::list",
  input: Schema.Struct({
    account,
    card_id: onCard.card_id,
    page: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 19, minimum: 0 })),
      "Which page, from 0; a page with fewer than 50 comments is the last."
    ),
  }),
  output: Schema.Struct({
    more: Schema.Boolean,
    next_page: Schema.NullOr(Schema.Int),
    comments: Schema.Array(
      Schema.Struct({
        ...Comment.fields,
        author,
        more_characters: Schema.Int.annotate({
          description:
            "How many characters follow starts_with; 0 when it is all.",
        }),
        starts_with: Schema.String.annotate({
          description:
            "Its first 200 characters, or all of it when shorter: what trello::comments::update and trello::comments::delete take.",
        }),
        by: optional(
          By,
          "Who wrote it; left out when their account is no longer there."
        ),
      })
    ),
  }),
  readOnly: true,
});

/** What it takes, whether or not its line can show everyone it names. */
const CreateInput = takesOnly(
  Schema.Struct({
    ...onCard,
    ...seenBy,
    text: Schema.NonEmptyString.annotate({
      description: "The comment, Markdown.",
    }),
  })
);

export const createComment = defineFunction({
  approvalDescribe: describeId({ id: "trello::comments::create" }),
  description: `Adds a comment to a Trello card, in the person's name; Trello tells whoever watches the card, its list or its board, and those it mentions: @card is everyone on the card, @board everyone on the board, and @name someone on the board, or in its Workspace when that sees the board. ${ASKS} A text over 256 characters has to be approved where the whole call is shown.`,
  error: ChangeFailure,
  id: "trello::comments::create",
  input: CreateInput.check(showsWhole(commentLine)),
  onBehalf: "sends",
  output: Comment,
});

/** What it takes, whether or not its line can show everyone it names. */
const UpdateInput = takesOnly(
  Schema.Struct({
    ...onComment,
    text: Schema.NonEmptyString.annotate({
      description: "The comment's whole new text, Markdown.",
    }),
  })
);

export const updateComment = defineFunction({
  approvalDescribe: describeId({ id: "trello::comments::update" }),
  description: `Replaces the text of one of the person's comments on a Trello card. ${HANDS_BACK} ${ASKS} A text over 256 characters has to be approved where the whole call is shown.`,
  error: ChangeFailure,
  id: "trello::comments::update",
  input: UpdateInput.check(showsWhole(rewordCommentLine)),
  onBehalf: "sends",
  output: Schema.Struct({
    ...Comment.fields,
    ...handsBack({ text: Schema.optionalKey(Schema.String) }),
  }),
});

export const deleteComment = defineFunction({
  approvalDescribe: describeId({ id: "trello::comments::delete" }),
  description: `Deletes a comment on a Trello card for good, for everyone on the board. It runs only after the person approves exactly this call.`,
  error: SendFailure,
  id: "trello::comments::delete",
  input: takesOnly(Schema.Struct(onComment)),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCreateComment = describeContract(
  { ...createComment, input: CreateInput },
  refusedBy(createComment)
);
export const describeUpdateComment = describeContract(
  { ...updateComment, input: UpdateInput },
  refusedBy(updateComment)
);
export const describeDeleteComment = describeContract(deleteComment);
