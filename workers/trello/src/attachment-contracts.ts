// What is attached to a card: read, a link added, and one removed. Others see a new link, and one
// removed is gone, so both run only on the person's approval of exactly that call
// (`onBehalf: "sends"`), but for a link on a board that is the person's alone
// (`onBehalf: "nobody_else"`). Files are not uploaded here.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  refusedBy,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { ChangeFailure, RunsOrAsks, SendFailure } from "./failures.ts";
import {
  account,
  ASKS,
  Done,
  Failure,
  nameNow,
  onCard,
  optional,
  seenBy,
} from "./fields.ts";
import { attachLine, showsWhole } from "./lines.ts";
import { Attachment } from "./shapes.ts";

export const listAttachments = defineFunction({
  description: "Lists the files and links attached to a Trello card.",
  error: Failure,
  id: "trello::attachments::list",
  input: Schema.Struct({ account, card_id: onCard.card_id }),
  output: Schema.Struct({ attachments: Schema.Array(Attachment) }),
  readOnly: true,
});

const link = {
  name: optional(
    Schema.NonEmptyString.check(Schema.isMaxLength(256)),
    "What the link is called on the card; its address unless given."
  ),
  url: Schema.String.check(
    Schema.isPattern(/^https?:\/\/\S+$/u),
    Schema.makeFilter((url) => URL.canParse(url) || "it is no web address")
  ).annotate({
    description: "The whole web address, its http or https included.",
  }),
};

/** What it takes, whether or not its line can show where the link leads. */
const LinkInput = takesOnly(Schema.Struct({ ...onCard, ...link, ...seenBy }));

export const createAttachment = defineFunction({
  approvalDescribe: describeId({ id: "trello::attachments::create" }),
  description: `Attaches a link to a Trello card, for everyone who sees the board; Trello tells whoever watches the card, its list or its board. ${ASKS} On a private board only the person can see, trello::attachments::create-on-own-board does it without asking.`,
  error: ChangeFailure,
  id: "trello::attachments::create",
  input: LinkInput.check(
    showsWhole(
      attachLine,
      "the link's host is too long for the person to read whole, so they attach this one in Trello"
    )
  ),
  onBehalf: "sends",
  output: Attachment,
});

export const createOwnAttachment = defineFunction({
  description:
    "Attaches a link to a card of a private Trello board nobody but the person can see: they are alone on it, and it is in no Workspace or in one only they are in, with no Enterprise above it, since the admins of a paid Workspace and of an Enterprise see its private boards. On any other board, or when that cannot be told, it fails with AsksFirst, attaching nothing: trello::attachments::create does that.",
  error: RunsOrAsks,
  id: "trello::attachments::create-on-own-board",
  input: takesOnly(
    Schema.Struct({ ...link, account, card_id: onCard.card_id })
  ),
  onBehalf: "nobody_else",
  output: Attachment,
});

export const deleteAttachment = defineFunction({
  approvalDescribe: describeId({ id: "trello::attachments::delete" }),
  description:
    "Removes a file or link from a Trello card for good, for everyone on the board. It runs only after the person approves exactly this call.",
  error: SendFailure,
  id: "trello::attachments::delete",
  input: takesOnly(
    Schema.Struct({
      ...onCard,
      id: Id.annotate({ description: "From trello::attachments::list." }),
      name_now: nameNow("attachment"),
    })
  ),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCreateAttachment = describeContract(
  { ...createAttachment, input: LinkInput },
  refusedBy(createAttachment)
);
export const describeDeleteAttachment = describeContract(deleteAttachment);
