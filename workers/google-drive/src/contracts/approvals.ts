// Approvals: asking named people to approve a file, and their answers.
import { Schema } from "effect";
import { reads } from "google-suite";
import { asking } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";
import {
  address,
  addressList,
  approvalLine,
  cut,
  joined,
  line,
  nothing,
  moment,
} from "person-approval/line";
import type { Said } from "person-approval/line";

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
  title: "List a file's approvals",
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
  title: "Show an approval",
  ...reads,
  description:
    "Reads one approval on a file: its status and each reviewer's answer.",
  error: Failure,
  id: "google-drive::approvals::get",
  input: Schema.Struct(Target),
  output: Approval,
});

const saying = (message: string | undefined) =>
  message === undefined ? nothing : line`, saying ${cut(message)}`;

/** Every step of an approval is emailed, to whoever has the file: a reviewer without it hears nothing.
 * https://developers.google.com/workspace/drive/api/guides/approvals */
const TOLD = line`Who asked and every reviewer who can open it get an email`;

export const { contract: startApproval, describe: describeStartApproval } =
  asking({
    title: "Ask for an approval",
    description:
      "Asks people to approve a file of a Google Drive account. Drive emails those who can open the file, so share it with them first. Say with lock_file whether the file is locked against edits from the start, and with on_change what an edit does to the answers given; with reset the last approval locks the file.",
    error: Failure,
    id: "google-drive::approvals::start",
    input: Schema.Struct({
      ...onFile,
      due_at: Schema.optionalKey(Moment),
      lock_file: Schema.Boolean,
      message: Message,
      on_change: Schema.Literals(["reset", "keep"]).annotate({
        description:
          "When the file changes during the approval: reset takes back the approvals given (RESET_APPROVAL), and locks the file once all approved; keep does neither.",
      }),
      reviewers: Schema.Array(Email).check(Schema.isMinLength(1)),
    }),
    line: (input) => {
      const rules = line`, ${input.lock_file ? line`locked (editors can unlock)` : line`not locked meanwhile`}, ${input.on_change === "keep" ? line`edits keep approvals` : line`edits undo approvals, the last yes locks it`}`;
      return approvalLine(
        line`Ask ${addressList(input.reviewers)} to approve ${fileOf(input)}${input.due_at === undefined ? nothing : line` by ${moment(input.due_at)}`}${rules}${saying(input.message)}. They get an email if they can open it`,
        { account: input.account }
      );
    },
    output: Approval,
  });

const onApproval = { ...onFile, id: Id, started_by: Who };

const answer = (
  verb: "approve" | "decline" | "cancel",
  title: string,
  does: string,
  says: Said,
  then: Said
) =>
  asking({
    title,
    description: does,
    error: Failure,
    id: `google-drive::approvals::${verb}`,
    input: Schema.Struct({ ...onApproval, message: Message }),
    line: (input) =>
      approvalLine(
        line`${says} ${who(input.started_by)} for ${fileOf(input)}${saying(input.message)}. ${then}${TOLD}`,
        { account: input.account }
      ),
    output: Approval,
  });

export const { contract: approveApproval, describe: describeApproveApproval } =
  answer(
    "approve",
    "Approve a file",
    "Approves an approval on a file, as one of its reviewers. The last one to approve locks the file, unless it was started otherwise.",
    line`Approve what was asked by`,
    line`The last yes may lock the file. `
  );
export const { contract: declineApproval, describe: describeDeclineApproval } =
  answer(
    "decline",
    "Turn down an approval",
    "Declines an approval on a file, as one of its reviewers, which ends it.",
    line`Decline what was asked by`,
    line`That ends it. `
  );
export const { contract: cancelApproval, describe: describeCancelApproval } =
  answer(
    "cancel",
    "Cancel an approval",
    "Cancels an approval on a file, as the person who started it or an editor of the file.",
    line`Cancel the approval asked by`,
    nothing
  );

export const { contract: commentApproval, describe: describeCommentApproval } =
  asking({
    title: "Comment on an approval",
    description:
      "Adds a comment to an approval on a file, without answering it.",
    error: Failure,
    id: "google-drive::approvals::comment",
    input: Schema.Struct({ ...onApproval, message: Schema.NonEmptyString }),
    line: (input) =>
      approvalLine(
        line`Comment ${cut(input.message)} on the approval asked by ${who(input.started_by)} for ${fileOf(input)}. ${TOLD}`,
        { account: input.account }
      ),
    output: Approval,
  });

export const {
  contract: reassignApproval,
  describe: describeReassignApproval,
} = asking({
  title: "Ask someone else for an approval",
  description:
    "Adds reviewers to an approval in progress, or hands a reviewer's part to someone else; a reviewer who answered cannot be replaced.",
  error: Failure,
  id: "google-drive::approvals::reassign",
  input: Schema.Struct({
    ...onApproval,
    add: Schema.optionalKey(Schema.Array(Email)),
    message: Message,
    replace: Schema.optionalKey(
      Schema.Array(Schema.Struct({ from: Email, to: Email }))
    ),
  }).check(
    Schema.makeFilter(
      (input) =>
        (input.add ?? []).length + (input.replace ?? []).length > 0 ||
        "give add or replace"
    )
  ),
  line: (input) => {
    const { add = [], replace = [] } = input;
    // Shorter than elsewhere: the addresses of reviewers need the room.
    const asker =
      input.started_by === null
        ? line`an unnamed person`
        : who(input.started_by);
    const does = joined([
      ...(add.length === 0 ? [] : [line`ask ${addressList(add)} too`]),
      ...replace.map(
        ({ from, to }) => line`ask ${address(to)} instead of ${address(from)}`
      ),
    ]);
    return approvalLine(
      line`In the approval asked by ${asker} for ${fileOf(input)}: ${does}${saying(input.message)}. ${TOLD}`,
      { account: input.account }
    );
  },
  output: Approval,
});
