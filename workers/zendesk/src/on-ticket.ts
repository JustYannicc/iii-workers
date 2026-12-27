// What every function that changes a ticket shares: the ticket as the person knows it, whom it
// reaches, and the texts it cannot send.
import { Schema } from "effect";
import { quotedText } from "person-approval/line";

import { ZendeskId } from "./shapes.ts";
import { addressSaid, cut, quoted, whole } from "./words.ts";

const Said = Schema.String.check(Schema.isMinLength(1));
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

export const READS =
  "The person reads it when approving, and nothing is sent when Zendesk has it otherwise.";

/** What a call says of the ticket it changes, beside its number. */
export const onTicket = {
  cc_now: optional(
    Schema.Array(Said),
    `Everyone copied in on the ticket now (CCs), by email address, or by name when Zendesk has none. Leave out when nobody is. ${READS}`
  ),
  followers_now: optional(
    Schema.Array(Said),
    `Every agent who follows the ticket now, by email address; Zendesk mails them too. Leave out when nobody does. ${READS}`
  ),
  incidents_now: optional(
    Schema.Int.check(Schema.isGreaterThan(0)),
    `When the call solves a problem ticket: how many tickets linked to it as incidents are not solved yet (/api/v2/tickets/{id}/incidents). Zendesk solves them all too, and puts the comment on each. Leave out when none. ${READS}`
  ),
  requester_now: Said.annotate({
    description: `Whom the ticket is for, by email address (zendesk::users::get), or by name when Zendesk has none. ${READS}`,
  }),
  subject_now: Schema.String.annotate({
    description: `The ticket's subject now. ${READS}`,
  }),
};
export const ticketId = ZendeskId.annotate({ description: "The ticket's id." });

export const named = (values: readonly string[]) =>
  values.length === 0 ? "none" : values.map(whole).join(", ");

/** Somebody by their mail address, or by their name where Zendesk has none: that may have any letters. */
export const personSaid = (person: string, most: number) =>
  person.includes("@") ? addressSaid(person, most) : whole(person);

export const about = (
  id: number,
  input: { readonly requester_now: string; readonly subject_now: string },
  most: number,
  isBrief = false
) =>
  // Its number says which ticket it is, so a short line leaves out how long its subject is.
  `the Zendesk ticket ${(isBrief ? cut : quoted)(input.subject_now, most)} (${id}) of ${personSaid(input.requester_now, most)}`;
/** Whom Zendesk mails beside the requester: those copied in, and the agents who follow it. */
export const copied = (
  on: {
    readonly cc_now?: readonly string[] | undefined;
    readonly followers_now?: readonly string[] | undefined;
  },
  most: number
) =>
  [
    ["copied to", on.cc_now ?? []] as const,
    ["followed by", on.followers_now ?? []] as const,
  ]
    .map(([how, people]) =>
      people.length === 0
        ? ""
        : `, ${how} ${people.map((person) => personSaid(person, most)).join(", ")}`
    )
    .join("");

/**
 * What solving a problem ticket does to the tickets linked to it: Zendesk solves each and puts the
 * comment, if there is one, on it. Whom a text reaches is never what a shorter line leaves out.
 * https://support.zendesk.com/hc/en-us/articles/4408835103898
 */
export const solvesToo = (
  incidents: number | undefined,
  hasText: boolean,
  isBrief = false
) => {
  if (incidents === undefined) {
    return "";
  }
  const each = isBrief ? ", THIS TEXT ON EACH" : ", with this text on each";
  return `SOLVES ITS ${incidents} OPEN INCIDENT${incidents === 1 ? "" : "S"} TOO${hasText ? each : ""}. `;
};
/** What is wrong with a call that names incidents and solves nothing. */
export const solvesNone = (input: {
  readonly incidents_now?: number | undefined;
  readonly status?: string | undefined;
}) =>
  input.incidents_now !== undefined && input.status !== "solved"
    ? "incidents_now goes with status solved"
    : undefined;

/** `@name`, which copies an agent in; not the end of an email address. */
const MENTION = /(?<![\w.%+-])@\w[\w.-]*/gu;
const mentionsIn = (text: string) => new Set(text.match(MENTION));

/** What a call says on a ticket: a mention the cut would hide is named after it. */
export const saying = (text: string, most: number) => {
  const shown = quoted(text, most, quotedText);
  const seen = mentionsIn(shown);
  const hidden = [...mentionsIn(text)].filter((name) => !seen.has(name));
  return hidden.length === 0 ? shown : `${shown} naming ${named(hidden)}`;
};

/**
 * Zendesk fills in {{placeholders}} itself, and Liquid's {% tags %} decide what is said, after the
 * person approved:
 * https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_comments/#bodies
 */
export const PLACEHOLDER = /\{\{|\{%/u;
export const noPlaceholder = (...texts: readonly (string | undefined)[]) =>
  texts.some((text) => text !== undefined && PLACEHOLDER.test(text))
    ? "it holds a {{placeholder}} or a {% tag %}, which Zendesk replaces after the person approved: write what it should say"
    : undefined;
