// One comment: read, reworded and deleted. A task or project may be shared, so both changes run
// only on the person's approval of exactly that call (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import {
  account,
  ById,
  Done,
  Failure,
  HANDS_BACK,
  optional,
  replaced,
  SendFailure,
} from "./fields.ts";
import { Comment } from "./shapes.ts";

/** How much of a comment tells the person which one it is, in characters. */
export const ENOUGH = 200;

/** The comment as the person reads it when approving: its words, and its file when it has one. */
const seen = {
  file_name: optional(
    Schema.NonEmptyString,
    "The attached file's name, as file_name of todoist::comments::get gives it; left out when it has none. The person reads it when approving, and nothing changes when it is another."
  ),
  more_characters: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    "How many characters follow starts_with, as more_characters of todoist::comments::get gives it; 0 unless given. The person reads it when approving, and nothing changes when it is another number."
  ),
  starts_with: Schema.String.annotate({
    description:
      "How the comment begins now, exactly as starts_with of todoist::comments::get gives it: its first 200 characters, all of it when it is shorter, empty for one that is only a file. The person reads it when approving, and nothing changes when the comment begins otherwise.",
  }),
};

const namesIt = Schema.makeFilter(
  ({
    file_name,
    starts_with,
  }: {
    readonly file_name?: string;
    readonly starts_with: string;
  }) =>
    starts_with === "" && file_name === undefined
      ? "give starts_with, or file_name for a comment that is only a file"
      : true
);

export const getComment = defineFunction({
  title: "Read a comment",
  description:
    "Reads one comment of a Todoist account by its id, with what todoist::comments::update and todoist::comments::delete take to name it: starts_with, more_characters, and file_name when something is attached.",
  error: Failure,
  id: "todoist::comments::get",
  input: ById,
  output: Schema.Struct({
    ...Comment.fields,
    file_name: optional(
      Schema.String,
      "The attached file's name, or the title of an attached link."
    ),
    more_characters: Schema.Int.annotate({
      description: "How many characters follow starts_with; 0 when it is all.",
    }),
    starts_with: Schema.String.annotate({
      description: "Its first 200 characters, or all of it when shorter.",
    }),
  }),
  readOnly: true,
});

export const updateComment = defineFunction({
  title: "Edit a comment",
  approvalDescribe: describeId({ id: "todoist::comments::update" }),
  description: `Replaces the text of one comment of a Todoist account. Others see it when the project is shared, so it runs only after the person approves exactly this call. Of a long text they read how it begins and how long it is: let them approve it where the whole call is shown. ${HANDS_BACK} Todoist takes no empty text, so one that was only a file cannot be made so again.`,
  error: SendFailure,
  id: "todoist::comments::update",
  input: takesOnly(
    Schema.Struct({
      account,
      content: Schema.NonEmptyString.check(Schema.isMaxLength(15_000)).annotate(
        {
          description: "The comment's whole new text.",
        }
      ),
      id: Id,
      ...seen,
    })
  ).check(namesIt),
  onBehalf: "sends",
  output: Schema.Struct({
    ...Comment.fields,
    before: replaced({ content: Schema.String }),
  }),
});

export const deleteComment = defineFunction({
  title: "Delete a comment",
  approvalDescribe: describeId({ id: "todoist::comments::delete" }),
  description:
    "Deletes one comment of a Todoist account for good, with the file attached to it, for everyone who sees it. It runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "todoist::comments::delete",
  input: takesOnly(Schema.Struct({ account, id: Id, ...seen })).check(namesIt),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeUpdateComment = describeContract(updateComment);
export const describeDeleteComment = describeContract(deleteComment);
