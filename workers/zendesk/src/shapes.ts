/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker hands back, with the fields it stands behind. Zendesk sends more; what is not
// named here is dropped. Zendesk's own names are kept (snake_case), so a field reads the same
// here as in Zendesk's documentation.
import { Schema } from "effect";

const text = (description: string) => Schema.String.annotate({ description });
const nullable = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.NullOr(schema).annotate({ description });

/** A Zendesk id: a positive whole number. */
export const ZendeskId = Schema.Int.check(Schema.isGreaterThan(0));

/** How many a page holds: Zendesk allows 100 at most. */
export const PageSize = Schema.Int.check(
  Schema.isBetween({ maximum: 100, minimum: 1 })
);

export const Next = nullable(
  Schema.String,
  "Pass as cursor to read the next page; null on the last page."
);

/** A ticket as a list shows it. */
export const TicketSummary = Schema.Struct({
  assignee_id: nullable(Schema.Int, "The agent it is assigned to."),
  created_at: Schema.String,
  group_id: nullable(Schema.Int, "The group it is assigned to."),
  id: Schema.Int,
  link: nullable(
    Schema.String,
    "Where a person opens it in Zendesk's agent workspace."
  ),
  organization_id: nullable(Schema.Int, "The requester's organization."),
  priority: nullable(Schema.String, "low, normal, high or urgent."),
  requester_id: nullable(Schema.Int, "Who it is for."),
  status: text("new, open, pending, hold, solved or closed."),
  subject: Schema.String,
  tags: Schema.Array(Schema.String),
  type: nullable(Schema.String, "problem, incident, question or task."),
  updated_at: Schema.String,
});
export type TicketSummary = typeof TicketSummary.Type;

export const CustomFieldValue = Schema.Struct({
  id: Schema.Int,
  value: Schema.Unknown.annotate({
    description:
      "As Zendesk keeps it: text, a number, true or false, an option's value, a list of them, or null.",
  }),
});

/** A ticket with everything a person sees on it, but its conversation. */
export const Ticket = Schema.Struct({
  ...TicketSummary.fields,
  brand_id: nullable(Schema.Int, "The brand it came in through."),
  channel: nullable(
    Schema.String,
    "How it came in: web, email, api, chat, voice and others."
  ),
  collaborator_ids: Schema.Array(Schema.Int).annotate({
    description: "People copied on it (CCs).",
  }),
  custom_fields: Schema.Array(CustomFieldValue).annotate({
    description:
      "Its custom fields' values by field id; zendesk::ticket-fields::list names them.",
  }),
  description: text("The first comment, as it was written."),
  due_at: nullable(Schema.String, "When a task is due."),
  follower_ids: Schema.Array(Schema.Int),
  problem_id: nullable(Schema.Int, "The problem an incident belongs to."),
  submitter_id: nullable(Schema.Int, "Who opened it, when not the requester."),
  ticket_form_id: nullable(Schema.Int, "The form it uses."),
});
export type Ticket = typeof Ticket.Type;

export const Attachment = Schema.Struct({
  content_type: Schema.String,
  file_name: Schema.String,
  id: Schema.Int,
  size: Schema.Int.annotate({ description: "In bytes." }),
});

export const Comment = Schema.Struct({
  attachments: Schema.Array(Attachment).annotate({
    description: "Files on it; zendesk::attachments::download reads one.",
  }),
  author_id: Schema.Int,
  body: text("The comment as text."),
  created_at: Schema.String,
  id: Schema.Int,
  public: Schema.Boolean.annotate({
    description:
      "true for a reply the requester sees, false for an internal note.",
  }),
});
export type Comment = typeof Comment.Type;

export const User = Schema.Struct({
  created_at: Schema.String,
  email: nullable(Schema.String, "Their primary email address."),
  id: Schema.Int,
  last_login_at: nullable(Schema.String, "When they last signed in."),
  locale: nullable(Schema.String, "Their language, such as en-US."),
  name: Schema.String,
  notes: nullable(Schema.String, "What agents wrote about them."),
  organization_id: nullable(Schema.Int, "Their default organization."),
  phone: nullable(Schema.String, "Their primary phone number."),
  role: text("end-user, agent or admin."),
  suspended: Schema.Boolean,
  tags: Schema.Array(Schema.String),
  time_zone: nullable(Schema.String, "Their time zone, such as London."),
});
export type User = typeof User.Type;

export const View = Schema.Struct({
  id: Schema.Int,
  personal: Schema.Boolean.annotate({
    description: "true for a view only this person has.",
  }),
  title: Schema.String,
});

export const TicketField = Schema.Struct({
  active: Schema.Boolean,
  description: Schema.String,
  id: Schema.Int,
  options: Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String })
  ).annotate({
    description:
      "The choices of a drop-down or multi-select field: set a value, not a name.",
  }),
  required: Schema.Boolean.annotate({
    description: "Whether an agent must fill it in to solve a ticket.",
  }),
  system: Schema.Boolean.annotate({
    description:
      "true for Zendesk's own fields (subject, status…), false for custom ones.",
  }),
  title: Schema.String,
  type: text("text, textarea, checkbox, date, integer, decimal, tagger…"),
});

export const Macro = Schema.Struct({
  description: nullable(Schema.String, "What it does, in its author's words."),
  id: Schema.Int,
  title: Schema.String,
});

export const SearchResult = Schema.Struct({
  created_at: nullable(Schema.String, "When it was created."),
  id: Schema.Int,
  link: nullable(
    Schema.String,
    "For a ticket, where a person opens it in Zendesk."
  ),
  status: nullable(Schema.String, "For a ticket, its status."),
  title: text("A ticket's subject, or the name of anything else."),
  type: text("ticket, user, organization or group."),
  updated_at: nullable(Schema.String, "When it last changed."),
});
