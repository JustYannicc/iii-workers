// Approvals: asking named people to approve a file, and their answers.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Email,
  Failure,
  FileId,
  Id,
  NextPage,
  PageInput,
  Person,
  RFC3339,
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

export const startApproval = defineFunction({
  ...writes,
  description:
    "Asks people to approve a file of a Google Drive account. Drive emails them; lock_file stops edits while it runs.",
  error: Failure,
  id: "google-drive::approvals::start",
  input: Schema.Struct({
    account,
    due_at: Schema.optionalKey(RFC3339),
    file_id: FileId,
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
  output: Approval,
});

const answer = (verb: "approve" | "decline" | "cancel", does: string) =>
  defineFunction({
    ...writes,
    description: does,
    error: Failure,
    id: `google-drive::approvals::${verb}`,
    input: Schema.Struct({ ...Target, message: Message }),
    output: Approval,
  });

export const approveApproval = answer(
  "approve",
  "Approves an approval on a file, as one of its reviewers."
);
export const declineApproval = answer(
  "decline",
  "Declines an approval on a file, as one of its reviewers."
);
export const cancelApproval = answer(
  "cancel",
  "Cancels an approval on a file, as the person who started it."
);

export const commentApproval = defineFunction({
  ...writes,
  description: "Adds a comment to an approval on a file, without answering it.",
  error: Failure,
  id: "google-drive::approvals::comment",
  input: Schema.Struct({ ...Target, message: Schema.NonEmptyString }),
  output: Approval,
});

export const reassignApproval = defineFunction({
  ...writes,
  description:
    "Adds reviewers to an approval in progress, or hands a reviewer's part to someone else; a reviewer who answered cannot be replaced.",
  error: Failure,
  id: "google-drive::approvals::reassign",
  input: Schema.Struct({
    ...Target,
    add: Schema.optionalKey(Schema.Array(Email)),
    message: Message,
    replace: Schema.optionalKey(
      Schema.Array(Schema.Struct({ from: Email, to: Email }))
    ),
  }),
  output: Approval,
});
