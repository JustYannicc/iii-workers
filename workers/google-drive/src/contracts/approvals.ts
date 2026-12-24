// Approvals: asking named people to approve a file, and their answers.
import { Schema } from "effect";
import { reads } from "google-suite";
import { asking, closed } from "google-suite/asking";
import { fitted, quoted, whole } from "google-suite/words";
import { defineFunction } from "iii-effect/contract";

import { fileOf, Moment, onFile, Who, who } from "./asks.ts";
import {
  account,
  Email,
  Failure,
  FileId,
  Id,
  NextPage,
  PageInput,
  Person,
} from "./common.ts";

export const Approval = Schema.Struct({
  approved_revision_id: Schema.NullOr(Schema.String),
  completed_at: Schema.NullOr(Schema.String),
  created_at: Schema.NullOr(Schema.String),
  due_at: Schema.NullOr(Schema.String),
  file_id: Schema.String,
  id: Schema.String,
  initiator: Schema.NullOr(Person),
  modified_at: Schema.NullOr(Schema.String),
  reviewers: Schema.Array(
    Schema.Struct({
      response: Schema.String.annotate({
        description: "NO_RESPONSE, APPROVED or DECLINED.",
      }),
      reviewer: Person,
    })
  ),
  status: Schema.String.annotate({
    description: "IN_PROGRESS, APPROVED, DECLINED or CANCELLED.",
  }),
});

const Message = Schema.optionalKey(
  Schema.String.annotate({
    description: "Words shown in the notification and the approval's activity.",
  })
);

const Target = { account, file_id: FileId, id: Id };

export const listApprovals = defineFunction({
  ...reads,
  description: "Lists the approvals on a file of a Google Drive account.",
  error: Failure,
  id: "google-drive::approvals::list",
  input: Schema.Struct({ account, file_id: FileId, ...PageInput(100, "100") }),
  output: Schema.Struct({
    approvals: Schema.Array(Approval),
    next_page_token: NextPage,
  }),
});

export const getApproval = defineFunction({
  ...reads,
  description:
    "Reads one approval on a file: its status and each reviewer's answer.",
  error: Failure,
  id: "google-drive::approvals::get",
  input: Schema.Struct(Target),
  output: Approval,
});

const saying = (message: string | undefined, most: number) =>
  message === undefined ? "" : `, saying ${quoted(message, most)}`;
const people = (emails: readonly string[]) => emails.map(whole).join(", ");

/** Every step of an approval is emailed. https://developers.google.com/workspace/drive/api/guides/approvals */
const TOLD = "Who asked and every reviewer get an email";

export const { contract: startApproval, describe: describeStartApproval } =
  asking({
    description:
      "Asks people to approve a file of a Google Drive account. Drive emails them; lock_file stops edits while it runs, and the last approval locks the file unless on_change is keep.",
    error: Failure,
    id: "google-drive::approvals::start",
    input: Schema.Struct({
      ...onFile,
      due_at: Schema.optionalKey(Moment),
      lock_file: Schema.optionalKey(Schema.Boolean),
      message: Message,
      on_change: Schema.optionalKey(
        Schema.Literals(["reset", "keep"]).annotate({
          description:
            "When the file changes during the approval: reset the answers given (RESET_APPROVAL) or keep them.",
        })
      ),
      reviewers: Schema.Array(Email).check(Schema.isMinLength(1)),
    }),
    line: (input) =>
      fitted((most) => {
        const rules = [
          input.lock_file === undefined
            ? ""
            : `, ${input.lock_file ? "locked against edits from now on" : "not locked meanwhile"}`,
          input.on_change === undefined
            ? ""
            : `, an edit ${input.on_change === "keep" ? "keeps" : "takes back"} answers given`,
        ].join("");
        return `Ask ${people(input.reviewers)} to approve ${fileOf(input)}${input.due_at === undefined ? "" : ` by ${input.due_at}`}${rules}${saying(input.message, most)}. They get an email`;
      }, input.account),
    output: Approval,
  });

const onApproval = { ...onFile, id: Id, started_by: Who };

const answer = (
  verb: "approve" | "decline" | "cancel",
  does: string,
  says: string,
  then: string
) =>
  asking({
    description: does,
    error: Failure,
    id: `google-drive::approvals::${verb}`,
    input: Schema.Struct({ ...onApproval, message: Message }),
    line: (input) =>
      fitted(
        (most) =>
          `${says} ${who(input.started_by)} for ${fileOf(input)}${saying(input.message, most)}. ${then}${TOLD}`,
        input.account
      ),
    output: Approval,
  });

export const { contract: approveApproval, describe: describeApproveApproval } =
  answer(
    "approve",
    "Approves an approval on a file, as one of its reviewers. The last one to approve locks the file, unless it was started otherwise.",
    "Approve what was asked by",
    "The last yes may lock the file. "
  );
export const { contract: declineApproval, describe: describeDeclineApproval } =
  answer(
    "decline",
    "Declines an approval on a file, as one of its reviewers, which ends it.",
    "Decline what was asked by",
    "That ends it. "
  );
export const { contract: cancelApproval, describe: describeCancelApproval } =
  answer(
    "cancel",
    "Cancels an approval on a file, as the person who started it.",
    "Cancel the approval asked by",
    ""
  );

export const { contract: commentApproval, describe: describeCommentApproval } =
  asking({
    description:
      "Adds a comment to an approval on a file, without answering it.",
    error: Failure,
    id: "google-drive::approvals::comment",
    input: Schema.Struct({ ...onApproval, message: Schema.NonEmptyString }),
    line: (input) =>
      fitted(
        (most) =>
          `Comment ${quoted(input.message, most)} on the approval asked by ${who(input.started_by)} for ${fileOf(input)}. ${TOLD}`,
        input.account
      ),
    output: Approval,
  });

export const {
  contract: reassignApproval,
  describe: describeReassignApproval,
} = asking({
  description:
    "Adds reviewers to an approval in progress, or hands a reviewer's part to someone else; a reviewer who answered cannot be replaced.",
  error: Failure,
  id: "google-drive::approvals::reassign",
  input: Schema.Struct({
    ...onApproval,
    add: Schema.optionalKey(Schema.Array(Email)),
    message: Message,
    replace: Schema.optionalKey(
      Schema.Array(closed(Schema.Struct({ from: Email, to: Email })))
    ),
  }).check(
    Schema.makeFilter(
      (input) =>
        (input.add ?? []).length + (input.replace ?? []).length > 0 ||
        "give add or replace"
    )
  ),
  line: (input) =>
    fitted((most) => {
      const { add = [], replace = [] } = input;
      const does = [
        ...(add.length === 0 ? [] : [`ask ${people(add)} too`]),
        ...replace.map(
          ({ from, to }) => `ask ${whole(to)} instead of ${whole(from)}`
        ),
      ].join(", ");
      return `In the approval asked by ${who(input.started_by)} for ${fileOf(input)}: ${does}${saying(input.message, most)}. ${TOLD}`;
    }, input.account),
  output: Approval,
});
