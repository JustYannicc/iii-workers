// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Zendesk account; without it the default account is used.
// Functions marked readOnly change nothing in Zendesk; every other one acts in the person's name.
import { blanked } from "connect/service-contract";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { writeLine, wrongWrite } from "./api-writes.ts";
import { asking, AskFailure } from "./asking.ts";
import { NotOffered } from "./not-offered.ts";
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
import { WhomAfter, WhoMayUseIt } from "./who-may-use.ts";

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
export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { NeedsPersonApproval } from "person-approval/contract";
export { NotWhatWasApproved } from "./asking.ts";
export { NotOffered } from "./not-offered.ts";
export {
  onAccountRemoved,
  TicketChanged,
  ticketChanged,
} from "./event-contracts.ts";
export { WhoMayUseIt } from "./who-may-use.ts";
export {
  applyMacro,
  describeApplyMacro,
  previewMacro,
} from "./macro-contracts.ts";
export {
  createComment,
  createTicket,
  describeCreateComment,
  describeCreateTicket,
  describeUpdateTicket,
  updateTicket,
} from "./ticket-change-contracts.ts";
export { createUpload, describeCreateUpload } from "./upload-contracts.ts";
export {
  deleteApiToken,
  deleteOAuthClient,
  describeDeleteApiToken,
  describeDeleteOAuthClient,
  describeRevokeOAuthToken,
  describeUpdateApiToken,
  describeUpdateOAuthClient,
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
  describeChangePassword,
  describeCreateApiToken,
  describeCreateOAuthClient,
  describePlaceCall,
  describeRenewOAuthClientSecret,
  describeReplyToConversation,
  describeSetUpTwoFactor,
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

export const getMe = defineFunction({
  title: "Show who you are in Zendesk",
  description:
    "Who the connected Zendesk account is: the person's own Zendesk user, with their role.",
  error: Failure,
  id: "zendesk::me::get",
  input: Schema.Struct({ account }),
  output: User,
  readOnly: true,
});

export const listTickets = defineFunction({
  title: "List tickets",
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
  title: "Read a ticket",
  description:
    "Gets one Zendesk ticket with every field a person sees on it. Its conversation is zendesk::comments::list.",
  error: Failure,
  id: "zendesk::tickets::get",
  input: Schema.Struct({ account, id: ticketId }),
  output: Ticket,
  readOnly: true,
});

export const listComments = defineFunction({
  title: "Read a ticket's conversation",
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

export const search = defineFunction({
  title: "Search Zendesk",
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
  title: "List views",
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
  title: "List the tickets in a view",
  description:
    "Lists the tickets in one Zendesk view, in the view's own order, as the agent workspace shows them.",
  error: Failure,
  id: "zendesk::views::tickets",
  input: Schema.Struct({ account, cursor, id: id("view"), size }),
  output: TicketPage,
  readOnly: true,
});

export const getUser = defineFunction({
  title: "Look up a user",
  description:
    "Gets one Zendesk user, such as a ticket's requester: name, email, phone, role, organization and the notes agents keep about them.",
  error: Failure,
  id: "zendesk::users::get",
  input: Schema.Struct({ account, id: id("user") }),
  output: User,
  readOnly: true,
});

export const listTicketFields = defineFunction({
  title: "List ticket fields",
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
  title: "List macros",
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

export const downloadAttachment = defineFunction({
  title: "Download an attachment",
  description:
    "Reads one file attached to a Zendesk comment, such as a customer's screenshot, as base64.",
  error: Failure,
  id: "zendesk::attachments::download",
  input: Schema.Struct({ account, id: id("attachment") }),
  output: Schema.Struct({
    ...Attachment.fields,
    base64: Schema.String.annotate({ description: "The file's bytes." }),
    blanked,
  }),
  readOnly: true,
});

// Everything else in Zendesk's Support API v2: triggers, automations, SLAs, organizations, groups,
// users, custom objects and the rest of its 693 operations. The path is fixed under /api/v2 of the
// account's own subdomain.
const ApiPath = Schema.String.check(
  Schema.isPattern(/^\/api\/v2(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)+$/u)
).annotate({
  description:
    "A path of Zendesk's Support API v2, such as /api/v2/organizations/12.json, as in Zendesk's API reference. Paths of Zendesk's own credentials (API tokens, OAuth, signing secrets) refuse: use zendesk::api-tokens::*, zendesk::oauth-clients::*, zendesk::oauth-tokens::*, zendesk::webhooks::signing-secret and zendesk::me::password::change.",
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
  title: "Read anything else in Zendesk",
  description:
    "Reads anything in Zendesk's Support API v2 the typed functions do not cover (GET), such as organizations, groups, SLA policies, triggers or satisfaction ratings. Changes nothing. Credentials in Zendesk's answers are blanked.",
  error: Schema.Union([Failure, NotOffered]),
  id: "zendesk::api::read",
  input: Schema.Struct({ account, path: ApiPath, query: ApiQuery }),
  output: ApiAnswer,
  readOnly: true,
});

export const { contract: apiWrite, describe: describeApiWrite } = asking({
  title: "Change anything else in Zendesk",
  description:
    "Sends one write to Zendesk's Support API v2 that no other function covers: merging and deleting tickets, bringing a deleted one back, side conversations, organizations, groups' names, macros' and views' titles, suspended tickets. Only the writes its README lists go out, since a person can only agree to an effect somebody knows; any other fails, saying what to do instead.",
  error: Schema.Union([...AskFailure.members, WhoMayUseIt]),
  id: "zendesk::api::write",
  input: Schema.Struct({
    account,
    fields: optional(
      Schema.Record(Schema.String, Schema.Json),
      "The write's fields as the README names them, without Zendesk's wrapper object; one it does not take is refused by name."
    ),
    method: Schema.Literals(["POST", "PUT", "DELETE"]),
    now: optional(
      Schema.Record(Schema.String, Schema.String),
      'What each id stands for, as Zendesk has it now, such as {"ticket": "Printer jam"} for /tickets/7. A call without it is told what to give. The person reads it when approving, and nothing changes when it is another.'
    ),
    path: ApiPath,
  }),
  line: writeLine,
  output: Schema.Struct({
    ...ApiAnswer.fields,
    before: optional(
      Schema.Unknown,
      "What was changed or deleted, as Zendesk had it just before."
    ),
    who_may_use_it: optional(
      WhomAfter,
      "For a view or a macro that was changed: as_before; changed when Zendesk now lets others use it than before, whom before.view.restriction or before.macro.restriction names, so tell the person, who sets it right in Zendesk; not_said when Zendesk does not tell."
    ),
  }),
  wrong: wrongWrite,
});
