// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Zendesk account; without it the default account is used.
// Functions marked readOnly change nothing in Zendesk; every other one acts in the person's name.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

import { service } from "./service.ts";
import {
  Attachment,
  Comment,
  Macro,
  Next,
  PageSize,
  SearchResult,
  Ticket,
  TicketField,
  TicketSummary,
  User,
  View,
  ZendeskId,
} from "./shapes.ts";

export {
  Attachment,
  Comment,
  Macro,
  SearchResult,
  Ticket,
  TicketField,
  TicketSummary,
  User,
  View,
} from "./shapes.ts";
export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";
export { NotOffered } from "./not-offered.ts";
export {
  deleteApiToken,
  deleteOAuthClient,
  listApiTokens,
  listOAuthClients,
  listOAuthTokens,
  revokeOAuthToken,
  updateApiToken,
  updateOAuthClient,
} from "./credential-contracts.ts";
export {
  changePassword,
  createApiToken,
  createOAuthClient,
  getBilling,
  getReport,
  listConversations,
  placeCall,
  readApp,
  renewOAuthClientSecret,
  replyToConversation,
  setUpTwoFactor,
  storeWebhookSecret,
  ticketViewers,
} from "./planned-contracts.ts";

/** What any Zendesk function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

const cursor = optional(
  Schema.String,
  "next of the previous page, to read the page after it."
);
const size = optional(
  PageSize,
  "How many to return; the pageSize setting unless given."
);
const id = (what: string) =>
  ZendeskId.annotate({ description: `The ${what}'s id.` });
const ticketId = id("ticket");
const TicketPage = Schema.Struct({
  next: Next,
  tickets: Schema.Array(TicketSummary),
});

const Status = Schema.Literals(["new", "open", "pending", "hold", "solved"]);
const Priority = Schema.Literals(["low", "normal", "high", "urgent"]);
const Kind = Schema.Literals(["problem", "incident", "question", "task"]);
const CustomFields = Schema.Array(
  Schema.Struct({
    id: ZendeskId,
    value: Schema.Unknown.annotate({
      description:
        "Text, a number, true or false, a drop-down option's value, or a list of values for a multi-select.",
    }),
  })
);
const Tags = Schema.Array(Schema.String.check(Schema.isMinLength(1)));
const Body = Schema.String.check(Schema.isMinLength(1));

export const getMe = defineFunction({
  description:
    "Who the connected Zendesk account is: the person's own Zendesk user, with their role.",
  error: Failure,
  id: "zendesk::me::get",
  input: Schema.Struct({ account }),
  output: User,
  readOnly: true,
});

export const listTickets = defineFunction({
  description:
    "Lists the tickets the person can see in Zendesk, newest change first unless sorted otherwise. Archived tickets (closed long ago) are left out by Zendesk: find those with zendesk::search. For a queue, use zendesk::views::tickets.",
  error: Failure,
  id: "zendesk::tickets::list",
  input: Schema.Struct({
    account,
    cursor,
    size,
    sort: optional(
      Schema.Literals([
        "updated_at",
        "-updated_at",
        "id",
        "-id",
        "status",
        "-status",
      ]),
      "What to order by; a leading - is newest or highest first. -updated_at unless given."
    ),
  }),
  output: TicketPage,
  readOnly: true,
});

export const getTicket = defineFunction({
  description:
    "Gets one Zendesk ticket with every field a person sees on it. Its conversation is zendesk::comments::list.",
  error: Failure,
  id: "zendesk::tickets::get",
  input: Schema.Struct({ account, id: ticketId }),
  output: Ticket,
  readOnly: true,
});

export const createTicket = defineFunction({
  description:
    "Opens a Zendesk ticket. The first comment is public unless public is false; without a requester, the person is the requester.",
  error: Failure,
  id: "zendesk::tickets::create",
  input: Schema.Struct({
    account,
    assignee_id: optional(ZendeskId, "The agent to assign it to."),
    body: Body.annotate({ description: "The first comment." }),
    custom_fields: optional(CustomFields, "Custom fields to set."),
    group_id: optional(ZendeskId, "The group to assign it to."),
    priority: optional(Priority, "How urgent it is."),
    public: optional(
      Schema.Boolean,
      "false to make the first comment an internal note. true unless given."
    ),
    requester: optional(
      Schema.Union([
        ZendeskId,
        Schema.Struct({
          email: Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u)),
          name: Schema.optionalKey(Schema.String),
        }),
      ]),
      "Who it is for: a user id, or an email address (and name) Zendesk finds the user by, or adds one with."
    ),
    status: optional(Status, "new unless given."),
    subject: Schema.String.check(Schema.isMinLength(1)),
    tags: optional(Tags, "Tags to put on it."),
    type: optional(Kind, "What kind of ticket it is."),
  }),
  output: Ticket,
});

export const updateTicket = defineFunction({
  description:
    "Changes a Zendesk ticket's fields: status, priority, type, assignee, group, tags, subject, due date and custom fields. To reply or add a note, use zendesk::comments::create.",
  error: Failure,
  id: "zendesk::tickets::update",
  input: Schema.Struct({
    account,
    add_tags: optional(Tags, "Tags to add, keeping the others."),
    assignee_id: optional(
      Schema.NullOr(ZendeskId),
      "The agent to assign it to; null to unassign."
    ),
    custom_fields: optional(CustomFields, "Custom fields to set."),
    due_at: optional(
      Schema.NullOr(Schema.String),
      "When a task is due, as an ISO 8601 time; null to clear."
    ),
    group_id: optional(Schema.NullOr(ZendeskId), "The group to assign it to."),
    id: ticketId,
    priority: optional(Priority, "How urgent it is."),
    remove_tags: optional(Tags, "Tags to take off."),
    status: optional(Status, "Its new status."),
    subject: optional(
      Schema.String.check(Schema.isMinLength(1)),
      "A new subject."
    ),
    type: optional(Kind, "What kind of ticket it is."),
    updated_at: optional(
      Schema.String,
      "The ticket's updated_at as it was read. When given, Zendesk refuses the change (409) if someone changed the ticket since."
    ),
  }),
  output: Ticket,
});

export const listComments = defineFunction({
  description:
    "Reads a Zendesk ticket's conversation: replies the requester sees and internal notes, oldest first unless sorted otherwise, with their attachments.",
  error: Failure,
  id: "zendesk::comments::list",
  input: Schema.Struct({
    account,
    cursor,
    newest_first: optional(
      Schema.Boolean,
      "true for the newest comment first."
    ),
    size,
    ticket_id: ticketId,
  }),
  output: Schema.Struct({ comments: Schema.Array(Comment), next: Next }),
  readOnly: true,
});

export const createComment = defineFunction({
  description:
    "Replies on a Zendesk ticket, or adds an internal note: public true sends the requester an email, public false is seen by agents only. It may set the status in the same update, as Submit as Solved does.",
  error: Failure,
  id: "zendesk::comments::create",
  input: Schema.Struct({
    account,
    body: Body.annotate({ description: "What to say, as text." }),
    public: Schema.Boolean.annotate({
      description:
        "true for a reply the requester sees, false for an internal note.",
    }),
    status: optional(Status, "The status to set with it."),
    ticket_id: ticketId,
    uploads: optional(
      Schema.Array(Schema.String),
      "Tokens from zendesk::uploads::create, to attach files."
    ),
  }),
  output: Ticket,
});

export const search = defineFunction({
  description:
    "Searches Zendesk the way its search box does, across tickets, users, organizations and groups, such as status<solved assignee:me, type:user email:ada@example.com or 'printer jam'. At most 1000 results across pages.",
  error: Failure,
  id: "zendesk::search",
  input: Schema.Struct({
    account,
    page: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 })),
      "Which page, 1 unless given. Zendesk gives no result past the 1000th, whatever the page size."
    ),
    query: Schema.String.check(Schema.isMinLength(1)).annotate({
      description:
        "Zendesk search syntax, such as type:ticket status:open tags:vip.",
    }),
    size,
    sort_by: optional(
      Schema.Literals([
        "updated_at",
        "created_at",
        "priority",
        "status",
        "ticket_type",
      ]),
      "What to order by; relevance unless given."
    ),
    sort_order: optional(
      Schema.Literals(["asc", "desc"]),
      "desc unless given."
    ),
  }),
  output: Schema.Struct({
    count: Schema.Int.annotate({ description: "How many match in all." }),
    next_page: Schema.NullOr(Schema.Int).annotate({
      description: "The page to ask for next; null on the last page.",
    }),
    results: Schema.Array(SearchResult),
  }),
  readOnly: true,
});

export const listViews = defineFunction({
  description:
    "Lists the person's active Zendesk views: the queues in the left of the agent workspace.",
  error: Failure,
  id: "zendesk::views::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    complete: Schema.Boolean.annotate({
      description:
        "false when the list was cut after 2000 entries; true when it is all of them.",
    }),
    views: Schema.Array(View),
  }),
  readOnly: true,
});

export const viewTickets = defineFunction({
  description:
    "Lists the tickets in one Zendesk view, in the view's own order, as the agent workspace shows them.",
  error: Failure,
  id: "zendesk::views::tickets",
  input: Schema.Struct({ account, cursor, id: id("view"), size }),
  output: TicketPage,
  readOnly: true,
});

export const getUser = defineFunction({
  description:
    "Gets one Zendesk user, such as a ticket's requester: name, email, phone, role, organization and the notes agents keep about them.",
  error: Failure,
  id: "zendesk::users::get",
  input: Schema.Struct({ account, id: id("user") }),
  output: User,
  readOnly: true,
});

export const listTicketFields = defineFunction({
  description:
    "Lists a Zendesk account's ticket fields, Zendesk's own and custom, with the choices of drop-downs (priority, type and custom ones; custom ticket statuses are not among them): what custom_fields ids mean and which values they take.",
  error: Failure,
  id: "zendesk::ticket-fields::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    complete: Schema.Boolean.annotate({
      description:
        "false when the list was cut after 2000 entries; true when it is all of them.",
    }),
    fields: Schema.Array(TicketField),
  }),
  readOnly: true,
});

export const listMacros = defineFunction({
  description:
    "Lists the Zendesk macros the person can use: canned replies and actions an agent applies to a ticket.",
  error: Failure,
  id: "zendesk::macros::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    complete: Schema.Boolean.annotate({
      description:
        "false when the list was cut after 2000 entries; true when it is all of them.",
    }),
    macros: Schema.Array(Macro),
  }),
  readOnly: true,
});

export const applyMacro = defineFunction({
  description:
    "Applies a Zendesk macro to a ticket and saves it, as an agent does from the ticket: its reply or note with its files, field changes, tags and CCs (files a macro adds without any words are left out). Refused (409) if the ticket changed while the macro was being applied.",
  error: Failure,
  id: "zendesk::macros::apply",
  input: Schema.Struct({ account, id: id("macro"), ticket_id: ticketId }),
  output: Ticket,
});

export const downloadAttachment = defineFunction({
  description:
    "Reads one file attached to a Zendesk comment, such as a customer's screenshot, as base64.",
  error: Failure,
  id: "zendesk::attachments::download",
  input: Schema.Struct({ account, id: id("attachment") }),
  output: Schema.Struct({
    ...Attachment.fields,
    base64: Schema.String.annotate({ description: "The file's bytes." }),
  }),
  readOnly: true,
});

export const createUpload = defineFunction({
  description:
    "Uploads a file to Zendesk for a comment, and returns the token to pass to zendesk::comments::create. An unused upload expires after three days.",
  error: Failure,
  id: "zendesk::uploads::create",
  input: Schema.Struct({
    account,
    base64: Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "The file's bytes.",
    }),
    content_type: Schema.String.annotate({ description: "Such as image/png." }),
    file_name: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({ attachment: Attachment, token: Schema.String }),
});

// Everything else in Zendesk's Support API v2: triggers, automations, SLAs, organizations, groups,
// users, custom objects and the rest of its 693 operations. The path is fixed under /api/v2 of the
// account's own subdomain.
// Paths that mint or show Zendesk's own credentials are refused here: API tokens, OAuth clients
// and tokens, and webhook signing secrets have functions of their own that never return one.
const CREDENTIALS =
  /^\/api\/v2\/(?:api_tokens|oauth)(?:[/.]|$)|signing_secret/u;
const ApiPath = Schema.String.check(
  Schema.isPattern(/^\/api\/v2(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)+$/u),
  Schema.makeFilter((path: string) =>
    CREDENTIALS.test(path)
      ? "a path that mints or shows Zendesk credentials is refused"
      : undefined
  )
).annotate({
  description:
    "A path of Zendesk's Support API v2, such as /api/v2/organizations/12.json, as in Zendesk's API reference. Paths for API tokens, OAuth clients and tokens, and webhook signing secrets are refused: use zendesk::api-tokens::*, zendesk::oauth-clients::*, zendesk::oauth-tokens::* and zendesk::webhooks::signing-secret.",
});
const ApiQuery = optional(
  Schema.Record(Schema.String, Schema.String),
  'Query parameters, such as {"page[size]":"100"}.'
);
const ApiAnswer = Schema.Struct({
  body: Schema.Unknown.annotate({
    description: "Zendesk's answer as it sent it, or null for an empty one.",
  }),
});

export const apiRead = defineFunction({
  description:
    "Reads anything in Zendesk's Support API v2 the typed functions do not cover (GET), such as organizations, groups, SLA policies, triggers or satisfaction ratings. Changes nothing.",
  error: Failure,
  id: "zendesk::api::read",
  input: Schema.Struct({ account, path: ApiPath, query: ApiQuery }),
  output: ApiAnswer,
  readOnly: true,
});

export const apiWrite = defineFunction({
  description:
    "Changes anything in Zendesk's Support API v2 the typed functions do not cover (POST, PUT, PATCH or DELETE), such as merging tickets, editing an organization or a trigger. Acts in the person's name.",
  error: Failure,
  id: "zendesk::api::write",
  input: Schema.Struct({
    account,
    body: optional(
      Schema.Unknown,
      "Sent as JSON, as Zendesk's reference shows."
    ),
    method: Schema.Literals(["POST", "PUT", "PATCH", "DELETE"]),
    path: ApiPath,
    query: ApiQuery,
  }),
  output: ApiAnswer,
});
