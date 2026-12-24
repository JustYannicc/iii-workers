// What a macro would do to a ticket, and doing it: the person approves what the preview said.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { AskFailure, asking } from "./asking.ts";
import {
  about,
  copied,
  noPlaceholder,
  onTicket,
  ticketId,
} from "./on-ticket.ts";
import { service } from "./service.ts";
import { Ticket, ZendeskId } from "./shapes.ts";
import { fitted, listing, quoted, whole } from "./words.ts";

const { account } = service;
const Said = Schema.String.check(Schema.isMinLength(1));

/** What a macro would do to a ticket, as a person reads it. */
const planned = {
  ...onTicket,
  changes: Schema.Array(Said).annotate({
    description:
      "What the macro changes on the ticket, one entry each, as zendesk::macros::preview words them.",
  }),
  comment: Schema.NullOr(
    Schema.Struct({
      files: Schema.Int.annotate({
        description: "How many files the macro attaches.",
      }),
      formatted: Schema.Boolean.annotate({
        description: "Whether text is HTML, which Zendesk sends formatted.",
      }),
      public: Schema.NullOr(Schema.Boolean).annotate({
        description:
          "true for a reply the requester sees, false for an internal note, null when Zendesk does not say.",
      }),
      text: Schema.String.annotate({
        description: "What it says, as it is sent: HTML when formatted.",
      }),
    }).annotate({ parseOptions: { onExcessProperty: "error" } })
  ).annotate({
    description: "The comment the macro adds; null when it adds none.",
  }),
  macro_name: Said.annotate({ description: "What the macro is called." }),
};
const macroOn = {
  account,
  id: ZendeskId.annotate({ description: "The macro's id." }),
  ticket_id: ticketId,
};

export const previewMacro = defineFunction({
  description:
    "Works out what a Zendesk macro would do to a ticket, changing nothing: the comment it would add, what it would change, and whom the ticket reaches. zendesk::macros::apply takes this answer as it is.",
  error: AskFailure,
  id: "zendesk::macros::preview",
  input: Schema.Struct(macroOn),
  output: Schema.Struct({
    ...planned,
    cc_now: Schema.Array(Schema.String),
  }),
  readOnly: true,
});

const visibility = (isPublic: boolean | null) => {
  if (isPublic === null) {
    return "comment, public or not as Zendesk has it,";
  }
  return isPublic ? "PUBLIC reply" : "internal note";
};

type MacroComment = NonNullable<typeof previewMacro.output.Type.comment>;
const commentLine = (
  { files, formatted, public: isPublic, text }: MacroComment,
  most: number
) =>
  `${visibility(isPublic)}${formatted ? " (HTML)" : ""} ${quoted(text, most)}${files === 0 ? "" : ` with ${files} files`}`;

export const { contract: applyMacro, describe: describeApplyMacro } = asking({
  description:
    "Applies a Zendesk macro to a ticket and saves it, as an agent does from the ticket: its reply or note with its files, field changes, tags and CCs. Give what zendesk::macros::preview answered; nothing is saved when the macro would do anything else by then. Refused (409) if the ticket changed while the macro was being applied.",
  error: AskFailure,
  id: "zendesk::macros::apply",
  input: Schema.Struct({ ...macroOn, ...planned }),
  line: (input) =>
    fitted(
      (most) =>
        `Apply macro ${whole(input.macro_name)} (${input.id}) to ${about(input.ticket_id, input, most)}${copied(input.cc_now)}: ${listing(
          input.comment === null ? undefined : commentLine(input.comment, most),
          ...input.changes
        )}. It may mail them`,
      input.account
    ),
  output: Ticket,
  wrong: ({ changes, comment }) =>
    comment === null && changes.length === 0
      ? "the macro changes nothing on this ticket"
      : noPlaceholder(comment?.text, ...changes),
});
