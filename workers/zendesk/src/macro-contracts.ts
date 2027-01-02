// What a macro would do to a ticket, and doing it: the person approves what the preview said.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { AskFailure, asking, closed } from "./asking.ts";
import { isWorded, sayingPeople } from "./changed.ts";
import {
  about,
  copied,
  noPlaceholder,
  onTicket,
  personSaid,
  saying,
  solvesToo,
  ticketId,
} from "./on-ticket.ts";
import { service } from "./service.ts";
import { Ticket, ZendeskId } from "./shapes.ts";
import { fittedOrBrief, listing, whole } from "./words.ts";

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
    closed(
      Schema.Struct({
        files: Schema.Array(
          closed(Schema.Struct({ id: ZendeskId, name: Said }))
        ).annotate({
          description: "The files the macro attaches, as Zendesk keeps them.",
        }),
        formatted: Schema.Boolean.annotate({
          description: "Whether text is HTML, which Zendesk sends formatted.",
        }),
        public: Schema.NullOr(Schema.Boolean).annotate({
          description:
            "true for a reply the requester sees, false for an internal note, null when Zendesk does not say, and zendesk::macros::apply then refuses.",
        }),
        text: Schema.String.annotate({
          description: "What it says, as it is sent: HTML when formatted.",
        }),
        uploads: Schema.Array(Said).annotate({
          description:
            "What Zendesk hands out to attach those files with. Nothing is saved when it would hand out others; the person reads the files.",
        }),
      })
    )
  ).annotate({
    description: "The comment the macro adds; null when it adds none.",
  }),
  left_out: Schema.Array(Said).annotate({
    description:
      "What the macro does that this worker cannot do, or that Zendesk does not say the outcome of, such as a side conversation. When there is anything, zendesk::macros::apply refuses, and a person applies the macro in Zendesk.",
  }),
  macro_name: Said.annotate({ description: "What the macro is called." }),
};
const macroOn = {
  account,
  id: ZendeskId.annotate({ description: "The macro's id." }),
  ticket_id: ticketId,
};

export const previewMacro = defineFunction({
  title: "Preview what a macro does to a ticket",
  description:
    "Works out what a Zendesk macro would do to a ticket, changing nothing: the comment it would add, what it would change, and whom the ticket reaches. zendesk::macros::apply takes this answer as it is.",
  error: AskFailure,
  id: "zendesk::macros::preview",
  input: Schema.Struct(macroOn),
  output: Schema.Struct({
    ...planned,
    cc_now: Schema.Array(Schema.String),
    followers_now: Schema.Array(Schema.String),
  }),
  readOnly: true,
});

type MacroComment = NonNullable<typeof previewMacro.output.Type.comment>;
const commentLine = (
  { files, formatted, public: isPublic, text }: MacroComment,
  most: number
) =>
  `${isPublic === true ? "PUBLIC reply" : "internal note"}${formatted ? " (HTML)" : ""} ${saying(text, most)}${files.length === 0 ? "" : ` with ${files.map(({ id, name }) => `${whole(name)} (${id})`).join(", ")}`}`;

export const { contract: applyMacro, describe: describeApplyMacro } = asking({
  title: "Apply a macro to a ticket",
  description:
    "Applies a Zendesk macro to a ticket and saves it, as an agent does from the ticket: its reply or note with its files, field changes, tags and CCs. Give what zendesk::macros::preview answered; nothing is saved when the macro would do anything else by then. Refused (409) if the ticket changed while the macro was being applied.",
  error: AskFailure,
  id: "zendesk::macros::apply",
  input: Schema.Struct({ ...macroOn, ...planned }),
  line: (input) =>
    fittedOrBrief(
      (most, isBrief) =>
        `Apply macro ${whole(input.macro_name)} (${input.id}) to ${about(input.ticket_id, input, most, isBrief)}${copied(input, most)}: ${listing(
          input.comment === null ? undefined : commentLine(input.comment, most),
          ...input.changes.map((change) =>
            sayingPeople(change, (person) => personSaid(person, most))
          )
        )}. ${solvesToo(input.incidents_now, input.comment !== null, isBrief)}It may mail them`,
      input.account
    ),
  output: Ticket,
  wrong: ({ changes, comment, left_out: left }) => {
    if (left.length > 0) {
      return `the macro also does what cannot be done here (${left.map(whole).join(", ")}): a person applies it in Zendesk`;
    }
    if (!changes.every(isWorded)) {
      return "changes are as zendesk::macros::preview words them: take its answer as it is";
    }
    if (comment === null && changes.length === 0) {
      return "the macro changes nothing on this ticket";
    }
    return comment !== null && comment.public === null
      ? "Zendesk does not say whether the macro's comment is public: a person applies it in Zendesk"
      : noPlaceholder(comment?.text, ...changes);
  },
});
