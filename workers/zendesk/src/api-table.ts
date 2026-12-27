// The writes zendesk::api::write sends, each with what the person approving it reads: an allow
// list, so a write Zendesk adds, or one whose effect nobody here has read up, does not go out. An
// entry names every field it takes, and its line shows each one given. People's roles and accounts,
// triggers, automations, webhooks, targets, SLAs, settings and credentials are no entries, nor is
// what another function does. From Zendesk's reference (`page`, under
// https://developer.zendesk.com/api-reference/ticketing/). Data, and pure.
import { Schema } from "effect";
import { quotedText } from "person-approval/line";

import { saying } from "./on-ticket.ts";
import { addressSaid, quoted, whole } from "./words.ts";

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
  shown: (value, most) => quoted(plain(value), most, quotedText),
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
  shown: (value, most) =>
    isAddresses(value)
      ? value.map((each) => addressSaid(each, most)).join(", ")
      : "",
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
  /** Whether it is somebody, by their mail address, or by their name where Zendesk has none. */
  readonly isPerson?: true;
  /** For a ticket: what `now` calls whom it is for and, where they matter, who is copied in. */
  readonly people?: { readonly others?: string; readonly requester: string };
  /** For a ticket: what `now` calls its files, and the field that, true, shows them to others. */
  readonly files?: { readonly thing: string; readonly when: string };
}

export interface Entry {
  /** What follows, as Zendesk documents it, for the person. */
  readonly effect: string;
  /** The same in the fewest words, for a line that has no room for all of it. */
  readonly brief?: (fields: Fields) => string;
  readonly fields: Readonly<Record<string, Kind>>;
  readonly method: "DELETE" | "POST" | "PUT";
  readonly named: readonly Named[];
  readonly page: string;
  /** Under /api/v2. */
  readonly path: string;
  readonly required: readonly string[];
  /** A text the write needs where a flag is true: without one Zendesk puts words of its own. */
  readonly words?: Readonly<Record<string, string>>;
  /** What it does, `{now:<thing>}` and the path's placeholders filled in. */
  readonly says: string;
  /** The fields in words, where one means nothing without another; each by its own name when left out. */
  readonly told?: (
    fields: Fields,
    most: number,
    params: Readonly<Record<string, string>>,
    isBrief: boolean
  ) => string;
  /** A view or a macro: who may use it is sent again as it is with a change, or nothing is changed. */
  readonly isForSome?: true;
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
/** A comment of a merge, and who sees it. */
const mergeComment = (
  words: Json | undefined,
  isPublic: Json | undefined,
  most: number,
  isBrief: boolean
) =>
  `(${isPublic === true ? "PUBLIC" : "private"}${isBrief ? "" : " comment"}${words === undefined ? "" : ` ${saying(plain(words), most)}`})`;
// https://support.zendesk.com/hc/en-us/articles/4408822451482 (users added by email)
const MAILED =
  "They are mailed, and added as users if new; triggers may mail others";
const MAILED_BRIEF = "They are mailed; triggers may mail others";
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
  fields: Entry["fields"],
  brief = effect
): Entry => ({
  body: under(thing),
  brief: () => brief,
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
  {
    ...HELD_BACK,
    by: "author.email",
    or: "author.name",
    isPerson: true,
    thing: "sender",
  },
];

const organization = { details: text, external_id: name, name, notes: text };
const listed = { active: flag, description: text, title: name };

export const TABLE: readonly Entry[] = [
  {
    body: ({ merged_ticket_id: merged = null, ...rest }) => ({
      ids: [merged],
      ...rest,
    }),
    // The merged ticket is closed, and its requester and CCs become CCs of the other:
    // https://support.zendesk.com/hc/en-us/articles/4408882445594
    effect: "No undo",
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
    // Without one the merged ticket's last public comment may stand there:
    // https://support.zendesk.com/hc/en-us/articles/4408882445594
    words: {
      source_comment_is_public: "source_comment",
      target_comment_is_public: "target_comment",
    },
    told: (fields, most, { ticket_id: ticket = "" }, isBrief) =>
      `closes ${plain(fields.merged_ticket_id ?? "")} ${mergeComment(
        fields.source_comment,
        fields.source_comment_is_public,
        most,
        isBrief
      )}, CCs its people on ${ticket} ${mergeComment(
        fields.target_comment,
        fields.target_comment_is_public,
        most,
        isBrief
      )}`,
  },
  {
    // https://support.zendesk.com/hc/en-us/articles/4408883872538
    effect: "It can be brought back for 30 days, then it is gone for good",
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
    brief: () => MAILED_BRIEF,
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
    brief: () => MAILED_BRIEF,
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
    // https://support.zendesk.com/hc/en-us/articles/4604333207578 and
    // https://support.zendesk.com/hc/en-us/articles/1260804207369
    effect:
      "Agents see it. Closing or reopening it mails none of its people, who can still reply; triggers may mail others",
    brief: ({ state: set }) =>
      `Agents see it; ${set === undefined ? "" : `${set === "closed" ? "closing" : "reopening"} mails nobody in it; `}triggers may mail others`,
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
    // https://support.zendesk.com/hc/en-us/articles/4408821199258
    "All agents see it; with a new name, Explore reports that filter by the old one find nothing",
    { description: text, name },
    "All agents see it; Explore reports by an old name go empty"
  ),
  {
    ...renamed(
      "macro",
      "macros",
      "title",
      "business-rules/macros/#update-macro",
      // Of one's title, description and actions left out, Zendesk's page does not say that they stay.
      "It changes for every agent who has it; active false takes it from them. Zendesk may reset its actions and whatever else is not given here",
      listed,
      "For all who have it; its actions, and what is not given, may be reset"
    ),
    // For this call https://developer.zendesk.com/zendesk/oas.yaml says nothing of one left out.
    isForSome: true,
  },
  deleted("macro", "macros", "title", "business-rules/macros/#delete-macro"),
  {
    ...renamed(
      "view",
      "views",
      "title",
      "business-rules/views/#update-view",
      "It changes for every agent who has it; active false takes it from them",
      { active: flag, title: name }
    ),
    // Of one left out https://developer.zendesk.com/zendesk/oas.yaml says both: "leaves the current
    // restriction untouched" (ViewRestrictionInput), and "To give all agents access to the view, omit
    // this property" (UpdateView). Sent again, it is right either way.
    isForSome: true,
  },
  deleted("view", "views", "title", "business-rules/views/#delete-view"),
  {
    // https://developer.zendesk.com/api-reference/ticketing/tickets/suspended_tickets/#recover-suspended-ticket
    effect:
      "It becomes a ticket, or part of the one it was sent for, with this account as requester, NOT the sender; agents may be mailed",
    brief: () =>
      "It becomes a ticket or part of one, this account its requester, NOT the sender; agents may be mailed",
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
