// What every function that changes a ticket shares: the ticket as the person knows it, whom it
// reaches, and the texts it cannot send.
import { Schema } from "effect";

import { ZendeskId } from "./shapes.ts";
import { quoted, whole } from "./words.ts";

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

export const about = (
  id: number,
  input: { readonly requester_now: string; readonly subject_now: string },
  most: number
) =>
  `the Zendesk ticket ${quoted(input.subject_now, most)} (${id}) of ${whole(input.requester_now)}`;
export const copied = (cc: readonly string[] | undefined) =>
  cc === undefined || cc.length === 0 ? "" : `, copied to ${named(cc)}`;

/**
 * Zendesk fills in {{placeholders}} itself, in a comment and a subject, after the person approved:
 * https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_comments/#bodies
 */
export const PLACEHOLDER = /\{\{/u;
export const noPlaceholder = (...texts: readonly (string | undefined)[]) =>
  texts.some((text) => text !== undefined && PLACEHOLDER.test(text))
    ? "it holds a {{placeholder}}, which Zendesk replaces after the person approved: write what it should say"
    : undefined;
