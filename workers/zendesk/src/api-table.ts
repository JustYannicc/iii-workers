// The writes zendesk::api::write sends, each with what the person approving it reads: an allow
// list, so a write Zendesk adds, or one whose effect nobody here has read up, does not go out. An
// entry names every field it takes, and its line shows each one given. People's roles and accounts,
// triggers, automations, webhooks, targets, SLAs, settings and credentials are no entries, nor is
// what another function does. From Zendesk's reference (`page`, under
// https://developer.zendesk.com/api-reference/ticketing/). Data, and pure.
import { Schema } from "effect";

import { saying } from "./on-ticket.ts";
import { quoted, whole } from "./words.ts";

type Json = typeof Schema.Json.Type;
/** The fields of a write, by name. */
export type Fields = Readonly<Record<string, Json>>;

/** What a field holds: whether a value is one, and how the person reads it. */
export interface Kind {
  readonly is: (value: Json) => boolean;
  readonly shown: (value: Json, most: number) => string;
  readonly takes: string;
}

const isText = Schema.is(Schema.NonEmptyString);
/** A value as text: a text as it is, anything else as JSON writes it. */
export const plain = (value: Json) =>
  isText(value) ? value : JSON.stringify(value);
const text: Kind = {
  is: isText,
  shown: (value, most) => quoted(plain(value), most),
  takes: "a text",
};
const said: Kind = {
  ...text,
  shown: (value, most) => saying(plain(value), most),
};
const name: Kind = {
  is: isText,
  shown: (value) => whole(plain(value)),
  takes: "a name",
};
const flag: Kind = {
  is: Schema.is(Schema.Boolean),
  shown: plain,
  takes: "true or false",
};
const id: Kind = {
  is: Schema.is(Schema.Int.check(Schema.isGreaterThan(0))),
  shown: plain,
  takes: "an id",
};
const isAddresses = Schema.is(
  Schema.Array(
    Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u))
  ).check(Schema.isMinLength(1))
);
const addresses: Kind = {
  is: isAddresses,
  shown: (value) => (isAddresses(value) ? value.map(whole).join(", ") : ""),
  takes: "a list of email addresses",
};
const state: Kind = {
  is: Schema.is(Schema.Literals(["open", "closed"])),
  shown: plain,
  takes: "open or closed",
};

/** Something named only by a number: what it is called now, and where Zendesk says so. */
export interface Named {
  /** The field of its answer that is the name, dotted for one inside another. */
  readonly by: string;
  /** The field that is when that one is empty. */
  readonly or?: string;
  /** What the answer keeps it under; a list is looked through for its id. */
  readonly in: string;
  /** The path that answers it, in the entry's placeholders or the names of its fields. */
  readonly path: string;
  /** What `now` calls it. */
  readonly thing: string;
  /** The placeholder or field that holds its id. */
  readonly id: string;
  /** For a ticket: what `now` calls whom it is for and, where they matter, who is copied in. */
  readonly people?: { readonly others?: string; readonly requester: string };
  /** For a ticket: what `now` calls its files, and the field that, true, shows them to others. */
  readonly files?: { readonly thing: string; readonly when: string };
}

export interface Entry {
  /** What follows, in Zendesk's own documented words, for the person. */
  readonly effect: string;
  readonly fields: Readonly<Record<string, Kind>>;
  readonly method: "DELETE" | "POST" | "PUT";
  readonly named: readonly Named[];
  readonly page: string;
  /** Under /api/v2. */
  readonly path: string;
  readonly required: readonly string[];
  /** What it does, `{now:<thing>}` and the path's placeholders filled in. */
  readonly says: string;
  /** The fields in words, where one means nothing without another; each by its own name when left out. */
  readonly told?: (fields: Fields, most: number) => string;
  /** The request's body, from the fields given; left out when it sends none. */
  readonly body?: (fields: Fields) => Json;
}

const under =
  (key: string) =>
  (fields: Fields): Json => ({ [key]: fields });

const TICKET: Named = {
  by: "subject",
  id: "ticket_id",
  in: "ticket",
  path: "/tickets/{ticket_id}",
  people: { requester: "requester" },
  thing: "ticket",
};
const SIDE: Named = {
  by: "subject",
  id: "side_conversation_id",
  in: "side_conversation",
  path: "/tickets/{ticket_id}/side_conversations/{side_conversation_id}",
  thing: "side conversation",
};
const named = (thing: string, plural: string, by: string): Named => ({
  by,
  id: `${thing}_id`,
  in: thing,
  path: `/${plural}/{${thing}_id}`,
  thing: thing.replaceAll("_", " "),
});
/** A comment of a merge and who sees it; without one Zendesk may still write its own. */
const mergeComment = (
  where: string,
  words: Json | undefined,
  isPublic: Json | undefined,
  most: number
) =>
  `${where} ${isPublic === true ? "PUBLIC" : "private"}${words === undefined ? "" : ` ${saying(plain(words), most)}`}`;
const MAILED = "They are mailed; triggers may mail others";
const GONE = "It is gone for good, for everyone";

/** A message as a side conversation takes one: its people as objects. */
const message = ({ to = [], ...rest }: Fields): Json => ({
  message: {
    ...rest,
    to: isAddresses(to) ? to.map((email) => ({ email })) : [],
  },
});

const renamed = (
  thing: string,
  plural: string,
  by: string,
  page: string,
  effect: string,
  fields: Entry["fields"]
): Entry => ({
  body: under(thing),
  effect,
  fields,
  method: "PUT",
  named: [named(thing, plural, by)],
  page,
  path: `/${plural}/{${thing}_id}`,
  required: [],
  says: `Change the ${thing} {now:${thing}}`,
});
const deleted = (
  thing: string,
  plural: string,
  by: string,
  page: string
): Entry => ({
  effect: GONE,
  fields: {},
  method: "DELETE",
  named: [named(thing, plural, by)],
  page,
  path: `/${plural}/{${thing}_id}`,
  required: [],
  says: `Delete the ${thing.replaceAll("_", " ")} {now:${thing.replaceAll("_", " ")}}`,
});

const HELD_BACK = named("suspended_ticket", "suspended_tickets", "subject");
const SUSPENDED: readonly Named[] = [
  HELD_BACK,
  { ...HELD_BACK, by: "author.email", or: "author.name", thing: "sender" },
];

const organization = { details: text, external_id: name, name, notes: text };
const listed = { active: flag, description: text, title: name };

export const TABLE: readonly Entry[] = [
  {
    body: ({ merged_ticket_id: merged = null, ...rest }) => ({
      ids: [merged],
      ...rest,
    }),
    effect: "They see both; no undo",
    fields: {
      merged_ticket_id: id,
      source_comment: said,
      source_comment_is_public: flag,
      target_comment: said,
      target_comment_is_public: flag,
    },
    method: "POST",
    named: [
      { ...TICKET, people: { others: "copied in", requester: "requester" } },
      {
        ...TICKET,
        // Zendesk copies them to the other ticket, on this comment.
        files: { thing: "merged files", when: "target_comment_is_public" },
        id: "merged_ticket_id",
        path: "/tickets/{merged_ticket_id}",
        people: { others: "merged copied in", requester: "merged requester" },
        thing: "merged ticket",
      },
    ],
    page: "tickets/tickets/#merge-tickets-into-target-ticket",
    path: "/tickets/{ticket_id}/merge",
    required: [
      "merged_ticket_id",
      "source_comment_is_public",
      "target_comment_is_public",
    ],
    says: "Merge {now:merged ticket} into {now:ticket}",
    told: (fields, most) =>
      `comments ${[
        mergeComment(
          "merged",
          fields.source_comment,
          fields.source_comment_is_public,
          most
        ),
        mergeComment(
          "other",
          fields.target_comment,
          fields.target_comment_is_public,
          most
        ),
      ].join("; ")}`,
  },
  {
    effect: "It can be brought back for 30 days",
    fields: {},
    method: "DELETE",
    named: [TICKET],
    page: "tickets/tickets/#delete-ticket",
    path: "/tickets/{ticket_id}",
    required: [],
    says: "Delete the ticket {now:ticket}",
  },
  {
    effect: "Agents see it again; Zendesk does not say here whom it is for",
    fields: {},
    method: "PUT",
    named: [
      {
        by: "subject",
        id: "ticket_id",
        in: "deleted_tickets",
        path: "/deleted_tickets",
        thing: "ticket",
      },
    ],
    page: "tickets/tickets/#restore-a-previously-deleted-ticket",
    path: "/deleted_tickets/{ticket_id}/restore",
    required: [],
    says: "Bring the deleted ticket {now:ticket} back",
  },
  {
    body: message,
    effect: MAILED,
    fields: { body: said, subject: said, to: addresses },
    method: "POST",
    named: [TICKET],
    page: "side_conversation/side_conversation/#create-side-conversation",
    path: "/tickets/{ticket_id}/side_conversations",
    required: ["body", "subject", "to"],
    says: "Start a side conversation on {now:ticket}",
  },
  {
    body: message,
    effect: MAILED,
    fields: { body: said, to: addresses },
    method: "POST",
    named: [TICKET, SIDE],
    page: "side_conversation/side_conversation/#reply-to-side-conversation",
    path: "/tickets/{ticket_id}/side_conversations/{side_conversation_id}/reply",
    required: ["body", "to"],
    says: "Reply in the side conversation {now:side conversation} on {now:ticket}",
  },
  {
    body: under("side_conversation"),
    effect: "Agents see it; triggers run and may mail the customer",
    fields: { state, subject: said },
    method: "PUT",
    named: [TICKET, SIDE],
    page: "side_conversation/side_conversation/#update-side-conversation",
    path: "/tickets/{ticket_id}/side_conversations/{side_conversation_id}",
    required: [],
    says: "Change the side conversation {now:side conversation} on {now:ticket}",
  },
  {
    body: under("organization"),
    effect: "All agents see it",
    fields: organization,
    method: "POST",
    named: [],
    page: "organizations/organizations/#create-organization",
    path: "/organizations",
    required: ["name"],
    says: "Add an organization",
  },
  renamed(
    "organization",
    "organizations",
    "name",
    "organizations/organizations/#update-organization",
    "All agents see it",
    organization
  ),
  renamed(
    "group",
    "groups",
    "name",
    "groups/groups/#update-group",
    "All agents see it",
    { description: text, name }
  ),
  renamed(
    "macro",
    "macros",
    "title",
    "business-rules/macros/#update-macro",
    "It changes for every agent who has it; active false takes it from them",
    listed
  ),
  deleted("macro", "macros", "title", "business-rules/macros/#delete-macro"),
  renamed(
    "view",
    "views",
    "title",
    "business-rules/views/#update-view",
    "It changes for every agent who has it; active false takes it from them",
    { active: flag, title: name }
  ),
  deleted("view", "views", "title", "business-rules/views/#delete-view"),
  {
    effect:
      "It becomes a ticket, or part of the one it was sent for, with this account as requester; agents may be mailed",
    fields: {},
    method: "PUT",
    named: SUSPENDED,
    page: "tickets/suspended_tickets/#recover-suspended-ticket",
    path: "/suspended_tickets/{suspended_ticket_id}/recover",
    required: [],
    says: "Recover the suspended ticket {now:suspended ticket} from {now:sender}",
  },
  {
    ...deleted(
      "suspended_ticket",
      "suspended_tickets",
      "subject",
      "tickets/suspended_tickets/#delete-suspended-ticket"
    ),
    named: SUSPENDED,
    says: "Delete the suspended ticket {now:suspended ticket} from {now:sender}",
  },
];

/** What another function of the worker does, by the path under /api/v2. */
export const ELSEWHERE: readonly (readonly [RegExp, string])[] = [
  [/^tickets$/u, "zendesk::tickets::create"],
  [/^tickets\/\d+(?:\/tags)?$/u, "zendesk::tickets::update"],
  [/^tickets\/\d+\/comments$/u, "zendesk::comments::create"],
  [/^uploads$/u, "zendesk::uploads::create"],
  [/^api_tokens(?:\/|$)/u, "zendesk::api-tokens::update or ::delete"],
  [/^oauth\/clients(?:\/|$)/u, "zendesk::oauth-clients::update or ::delete"],
  [/^oauth\/tokens(?:\/|$)/u, "zendesk::oauth-tokens::revoke"],
];
