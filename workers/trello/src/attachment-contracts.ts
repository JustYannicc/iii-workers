// What is attached to a card: read, a link added, and one removed, both changes on the person's
// approval of exactly that call (`onBehalf: "sends"`). Files are not uploaded here.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ChangeFailure, SendFailure } from "./failures.ts";
import {
  account,
  ASKS,
  Done,
  Failure,
  nameNow,
  onCard,
  optional,
} from "./fields.ts";
import { Attachment } from "./shapes.ts";

export const listAttachments = defineFunction({
  description: "Lists the files and links attached to a Trello card.",
  error: Failure,
  id: "trello::attachments::list",
  input: Schema.Struct({ account, card_id: onCard.card_id }),
  output: Schema.Struct({ attachments: Schema.Array(Attachment) }),
  readOnly: true,
});

export const createAttachment = defineFunction({
  approvalDescribe: describeId({ id: "trello::attachments::create" }),
  description: `Attaches a link to a Trello card. ${ASKS}`,
  error: ChangeFailure,
  id: "trello::attachments::create",
  input: Schema.Struct({
    ...onCard,
    name: optional(
      Schema.NonEmptyString.check(Schema.isMaxLength(256)),
      "What the link is called on the card; its address unless given."
    ),
    url: Schema.String.check(Schema.isPattern(/^https?:\/\/\S+$/u)).annotate({
      description: "The whole web address, its http or https included.",
    }),
  }),
  onBehalf: "sends",
  output: Attachment,
});

export const deleteAttachment = defineFunction({
  approvalDescribe: describeId({ id: "trello::attachments::delete" }),
  description:
    "Removes a file or link from a Trello card for good, for everyone on the board. It runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "trello::attachments::delete",
  input: Schema.Struct({
    ...onCard,
    id: Id.annotate({ description: "From trello::attachments::list." }),
    name_now: nameNow("attachment"),
  }),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCreateAttachment = describeContract(createAttachment);
export const describeDeleteAttachment = describeContract(deleteAttachment);
